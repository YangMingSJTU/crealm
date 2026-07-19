import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import Database from "better-sqlite3";
import {
  backupDatabaseAtomic,
  getLifecycleMarker,
  openWorkspace,
  setLifecycleMarker,
} from "../src/lib/workspace.mjs";
import { tempRoot, writeEvidence } from "../src/lib/evidence.mjs";

const scenarios = [
  "before_save",
  "during_transaction",
  "after_commit",
  "during_backup",
  "during_restore",
  "during_migration",
];
const suiteRoot = path.join(tempRoot, "fault-injection");
fs.rmSync(suiteRoot, { recursive: true, force: true });
fs.mkdirSync(suiteRoot, { recursive: true });
const results = [];

for (const scenario of scenarios) {
  results.push(await runScenario(scenario));
}

const evidence = {
  generated_at: new Date().toISOString(),
  termination_method: "Child process is forcibly terminated at a deterministic stdout fault hook.",
  scenarios: results,
  expected_failure_samples: results.map((result) => ({
    scenario: result.scenario,
    injected_process_exit: result.process_exit,
    rejected_or_recovered_artifact: result.observed,
  })),
  status: results.every((result) => result.passed) ? "PASS" : "FAIL",
};
writeEvidence("fault-injection.json", evidence);
process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
fs.rmSync(suiteRoot, { recursive: true, force: true });
if (evidence.status !== "PASS") process.exitCode = 1;

async function runScenario(scenario) {
  const scenarioRoot = path.join(suiteRoot, scenario, "active.crealm");
  const auxiliary = path.join(suiteRoot, scenario, scenario === "during_restore" ? "restored.crealm" : "candidate.sqlite3");
  fs.mkdirSync(path.dirname(scenarioRoot), { recursive: true });
  const setup = openWorkspace(scenarioRoot);
  setLifecycleMarker(setup.database, "baseline", "0.1.0");
  if (scenario === "during_backup" || scenario === "during_restore") {
    setup.database.exec("CREATE TABLE fault_payload(data BLOB NOT NULL); INSERT INTO fault_payload(data) VALUES (zeroblob(33554432));");
    setup.database.pragma("wal_checkpoint(TRUNCATE)");
  }
  const stableBackup = path.join(suiteRoot, scenario, "stable.sqlite3");
  if (scenario === "during_backup") await backupDatabaseAtomic(setup.database, stableBackup);
  setup.database.close();

  const child = spawn(process.execPath, [path.join(import.meta.dirname, "fault-worker.mjs"), scenario, scenarioRoot, auxiliary], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const ready = await waitForFaultHook(child, scenario);
  if (!ready) throw new Error(`fault_hook_not_reached:${scenario}`);
  const killed = child.kill("SIGKILL");
  const processExit = await waitForExit(child);

  const active = openWorkspace(scenarioRoot, { readonly: true });
  const marker = getLifecycleMarker(active.database);
  const integrity = active.database.pragma("integrity_check", { simple: true });
  const userVersion = active.database.pragma("user_version", { simple: true });
  const migrationTable = active.database.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'migration_probe'").get().count;
  active.database.close();

  let passed = integrity === "ok" && killed && processExit.code !== 0;
  let observed;
  switch (scenario) {
    case "before_save":
      passed &&= marker.marker === "baseline" && marker.revision === 1;
      observed = "No transaction started; last committed marker remained readable.";
      break;
    case "during_transaction":
      passed &&= marker.marker === "baseline" && marker.revision === 1;
      observed = "Uncommitted marker was rolled back; baseline remained readable.";
      break;
    case "after_commit":
      passed &&= marker.marker === "after-commit" && marker.revision === 2;
      observed = "Committed marker survived immediate process termination.";
      break;
    case "during_backup": {
      const stable = new Database(stableBackup, { readonly: true, fileMustExist: true });
      const stableIntegrity = stable.pragma("integrity_check", { simple: true });
      stable.close();
      passed &&= marker.marker === "baseline" && stableIntegrity === "ok" && !fs.existsSync(auxiliary) && fs.existsSync(`${auxiliary}.partial`);
      observed = "Active DB and last stable backup remained valid; partial backup was not published.";
      break;
    }
    case "during_restore":
      passed &&= marker.marker === "baseline" && !fs.existsSync(auxiliary) && fs.existsSync(`${auxiliary}.restoring`);
      observed = "Active workspace remained valid; incomplete staging directory was not promoted.";
      break;
    case "during_migration":
      passed &&= marker.marker === "baseline" && userVersion === 1 && migrationTable === 0;
      observed = "Schema transaction rolled back to version 1; migration table was absent.";
      break;
  }
  return {
    scenario,
    fault_hook: ready,
    process_exit: processExit,
    active_integrity: integrity,
    active_marker: marker,
    observed,
    passed,
  };
}

function waitForFaultHook(child, scenario) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`fault_hook_timeout:${scenario}:${stderr}`)), 20_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes(`FAULT_READY:${scenario}`)) {
        clearTimeout(timer);
        resolve(true);
      }
    });
    child.on("exit", (code) => {
      if (!stdout.includes(`FAULT_READY:${scenario}`)) {
        clearTimeout(timer);
        reject(new Error(`fault_worker_exited_early:${scenario}:${code}:${stderr}`));
      }
    });
  });
}

function waitForExit(child) {
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}
