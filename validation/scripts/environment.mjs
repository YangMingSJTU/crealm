import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { writeEvidence, tempRoot } from "../src/lib/evidence.mjs";

const packageJson = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8"));
const probeRoot = path.join(tempRoot, "environment");
fs.mkdirSync(probeRoot, { recursive: true });
const probeDbPath = path.join(probeRoot, "sqlite-version.sqlite3");
fs.rmSync(probeDbPath, { force: true });
const database = new Database(probeDbPath);
const sqliteVersion = database.prepare("SELECT sqlite_version() AS version").get().version;
const sqliteCompileOptions = database.pragma("compile_options");
database.close();
fs.rmSync(probeDbPath, { force: true });

const gpu = readGpuRegistry();
const ollamaCli = commandOutput("ollama", ["--version"]);
const ollamaService = await probeOllama();
const signing = {
  identity_configured: Boolean(process.env.CSC_LINK || process.env.WIN_CSC_LINK),
  signtool_available: commandOutput("where.exe", ["signtool.exe"]).status === 0,
};
const electronRuntime = readElectronRuntime();
const totalMemoryGb = os.totalmem() / 1024 ** 3;
const discreteGpu = gpu.some((item) => /NVIDIA|Radeon|Intel\(R\) Arc/i.test(item.name));

const evidence = {
  generated_at: new Date().toISOString(),
  host: {
    platform: os.platform(),
    release: os.release(),
    architecture: os.arch(),
    cpu: os.cpus()[0]?.model ?? "unknown",
    logical_processors: os.cpus().length,
    total_memory_bytes: os.totalmem(),
    free_memory_bytes_at_capture: os.freemem(),
    gpu,
    is_target_minimum_8gb_no_discrete_gpu: totalMemoryGb >= 7 && totalMemoryGb <= 9.5 && !discreteGpu,
  },
  runtimes: {
    node: shellVersion("node --version"),
    electron_node: process.version,
    npm: shellVersion("npm --version"),
    electron_package: packageJson.devDependencies.electron,
    electron_runtime: electronRuntime,
    better_sqlite3: packageJson.dependencies["better-sqlite3"],
    sqlite: sqliteVersion,
    sqlite_has_fts5: sqliteCompileOptions.some((option) => option.compile_options === "ENABLE_FTS5"),
    electron_builder: packageJson.devDependencies["electron-builder"],
    yauzl: packageJson.dependencies.yauzl,
    yazl: packageJson.dependencies.yazl,
    ollama_cli: ollamaCli,
    ollama_service: ollamaService,
  },
  licenses: {
    electron: "MIT",
    electron_builder: "MIT",
    better_sqlite3: "MIT",
    sqlite: "public-domain",
    yauzl: "MIT",
    yazl: "MIT",
    ollama: "MIT (client/runtime); model licenses are model-specific and not inferred",
  },
  signing,
  required_gate_status: {
    minimum_8gb_no_discrete_gpu: totalMemoryGb >= 7 && totalMemoryGb <= 9.5 && !discreteGpu ? "AVAILABLE" : "BLOCKED_ON_MISSING_HOST",
    windows_code_signing: signing.identity_configured && signing.signtool_available ? "AVAILABLE" : "BLOCKED_ON_SIGNING_IDENTITY_OR_TOOL",
    ollama_live_regression: ollamaService.available ? "AVAILABLE" : "BLOCKED_ON_LOCAL_RUNTIME",
  },
};

writeEvidence("environment.json", evidence);
process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);

function commandOutput(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: options.timeout ?? 5_000, windowsHide: true });
  return {
    status: result.status,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
  };
}

function shellVersion(commandLine) {
  return commandOutput(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", commandLine]).stdout;
}

function readElectronRuntime() {
  const executable = path.resolve(import.meta.dirname, "../node_modules/electron/dist/electron.exe");
  if (!fs.existsSync(executable)) return { status: "not_installed" };
  const result = spawnSync(executable, ["-e", "process.stdout.write(JSON.stringify(process.versions))"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  if (result.status !== 0) return { status: "probe_failed", error: (result.stderr ?? "").trim() };
  return { status: "available", versions: JSON.parse(result.stdout) };
}

function readGpuRegistry() {
  const script = [
    "Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Video'",
    "Get-ChildItem",
    "ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue }",
    "Where-Object { $_.DriverDesc }",
    "Select-Object -Unique DriverDesc,DriverVersion",
    "ConvertTo-Json -Compress",
  ].join(" | ");
  const result = commandOutput("powershell.exe", ["-NoProfile", "-Command", script]);
  if (result.status !== 0 || !result.stdout) return [];
  try {
    const parsed = JSON.parse(result.stdout);
    return (Array.isArray(parsed) ? parsed : [parsed]).map((item) => ({
      name: item.DriverDesc,
      driver_version: item.DriverVersion,
    }));
  } catch {
    return [];
  }
}

async function probeOllama() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_000);
  try {
    const response = await fetch("http://127.0.0.1:11434/api/version", { signal: controller.signal, redirect: "manual" });
    if (!response.ok) return { available: false, error_code: `http_${response.status}` };
    const body = await response.json();
    return { available: typeof body.version === "string", version: body.version ?? null };
  } catch (error) {
    return { available: false, error_code: error.name === "AbortError" ? "timeout" : "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}
