import { spawnSync } from "node:child_process";
import path from "node:path";
import { writeEvidence } from "../src/lib/evidence.mjs";

const profile = argument("--profile") ?? "quick";
const commands = [
  { name: "environment", args: ["scripts/environment.mjs"] },
  { name: "unit_and_contract_tests", args: ["--test", "--test-concurrency=1", "tests/ai-contract.test.mjs", "tests/security.test.mjs", "tests/workspace.test.mjs"] },
  { name: `capacity_${profile}`, args: ["scripts/capacity-benchmark.mjs", "--profile", profile] },
  { name: "fault_injection", args: ["scripts/fault-injection.mjs"] },
  { name: "ai_live", args: ["scripts/ai-live-regression.mjs"] },
];
const results = [];

for (const command of commands) {
  const result = spawnSync(process.execPath, command.args, {
    cwd: path.resolve(import.meta.dirname, ".."),
    encoding: "utf8",
    timeout: command.name.startsWith("capacity") ? 900_000 : 360_000,
    windowsHide: true,
  });
  const record = {
    name: command.name,
    exit_code: result.status,
    signal: result.signal,
    status: result.status === 0 ? "PASS" : "FAIL",
    output_tail: tail(result.stdout, 30),
    error_tail: tail(result.stderr, 30),
  };
  results.push(record);
  process.stdout.write(`${command.name}: ${record.status}\n`);
}

const summary = {
  generated_at: new Date().toISOString(),
  profile,
  commands: results,
  status: results.every((result) => result.status === "PASS") ? "PASS" : "FAIL",
};
writeEvidence("automation-summary.json", summary);

const report = spawnSync(process.execPath, ["scripts/generate-report.mjs"], {
  cwd: path.resolve(import.meta.dirname, ".."),
  encoding: "utf8",
  timeout: 30_000,
  windowsHide: true,
});
process.stdout.write(report.stdout ?? "");
process.stderr.write(report.stderr ?? "");
if (summary.status !== "PASS" || report.status !== 0) process.exitCode = 1;

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

function tail(value, lines) {
  return String(value ?? "").trim().split(/\r?\n/).slice(-lines);
}
