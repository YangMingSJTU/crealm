import fs from "node:fs";
import path from "node:path";
import { evidenceRoot, writeEvidence } from "../src/lib/evidence.mjs";

const environment = read("environment.json");
const automation = read("automation-summary.json");
const fullCapacity = read("capacity-full.json");
const quickCapacity = read("capacity-quick.json");
const faults = read("fault-injection.json");
const ai = read("ai-live.json");
const lifecycle = read("installer-lifecycle.json");
const capacity = fullCapacity ?? quickCapacity;

const gates = [
  gate("Automated unit and contract suite", commandStatus(automation, "unit_and_contract_tests"), "AI mock contracts, security boundaries, SQLite persistence/backup"),
  gate("Full reference-host capacity profile", fullCapacity?.status ?? "BLOCKED", fullCapacity ? metricSummary(fullCapacity) : "Full 10k/2k/400k profile not executed"),
  gate("Six deterministic process-termination faults", faults?.status ?? "BLOCKED", faults ? `${faults.scenarios.filter((item) => item.passed).length}/6 passed` : "No evidence file"),
  gate("Unsigned install/upgrade/uninstall retention", lifecycle?.unsigned_lifecycle ?? "BLOCKED", lifecycle ? `${lifecycle.steps?.filter((step) => step.passed).length ?? 0}/3 steps passed; workspace retained=${lifecycle.steps?.find((step) => step.name === "uninstall_and_retain_workspace")?.database_retained ?? false}` : "Lifecycle not executed"),
  gate("Signed Windows installer lifecycle", lifecycle?.signed_lifecycle ?? "BLOCKED", lifecycle?.signed_blocker ?? lifecycle?.blocker ?? "Lifecycle not executed"),
  gate("8 GB host without a discrete GPU", minimumHardwareStatus(environment, fullCapacity), minimumHardwareNote(environment)),
  gate("Live Ollama 20-fixture AI regression", ai?.status ?? "BLOCKED", ai ? `${ai.samples_passed ?? 0}/${ai.samples_executed ?? 0} passed; blocker=${ai.blocker ?? "none"}` : "No evidence file"),
];
const hasFailure = gates.some((item) => item.status === "FAIL");
const allPassed = gates.every((item) => item.status === "PASS");
const conclusion = allPassed ? "Ready" : "Needs Revision";
const result = {
  generated_at: new Date().toISOString(),
  conclusion,
  has_failure: hasFailure,
  gates,
  evidence_files: fs.existsSync(evidenceRoot) ? fs.readdirSync(evidenceRoot).sort() : [],
};
writeEvidence("conclusion.json", result);

const report = `# Crealm 1.0 技术验证证据\n\n` +
  `**结论：${conclusion}**。只有所有必需门禁均为 PASS 才可转 Ready；BLOCKED 不推测为通过。\n\n` +
  `## 环境与固定版本\n\n` +
  environmentLines(environment) +
  `\n## 门禁矩阵\n\n| 验证项 | 状态 | 证据摘要 |\n| --- | --- | --- |\n` +
  gates.map((item) => `| ${item.name} | **${item.status}** | ${escapeTable(item.evidence)} |`).join("\n") +
  `\n\n## 六类故障注入\n\n` +
  faultLines(faults) +
  `\n## 失败样例与阻塞\n\n` +
  failureLines(gates, faults) +
  `\n## 复现\n\n` +
  "```powershell\nSet-Location validation\nnpm ci --cache .npm-cache\nnpm run validate:quick\nnpm run validate:full\nnpm run dist:matrix\nnpm run test:lifecycle\n```\n\n" +
  "安装生命周期脚本只操作 `Crealm Validation Shell` 和 `validation/.tmp/installer-lifecycle/`。实时 AI 输出不写入证据文件，只保留哈希、字节数和合成样例的缺失/异常 token。\n";
fs.writeFileSync(path.join(evidenceRoot, "REPORT.md"), report, "utf8");
process.stdout.write(`${conclusion}\n`);

function read(name) {
  const target = path.join(evidenceRoot, name);
  return fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, "utf8")) : null;
}

function gate(name, status, evidence) {
  return { name, status: status === "PASS" || status === "FAIL" ? status : "BLOCKED", evidence };
}

function commandStatus(summary, name) {
  return summary?.commands?.find((command) => command.name === name)?.status ?? "BLOCKED";
}

function metricSummary(capacityEvidence) {
  const metrics = capacityEvidence.metrics;
  return `cold=${metrics.cold_process_total_ms.toFixed(1)}ms, search p95=${metrics.search_p95_ms.toFixed(2)}ms, autosave p95=${metrics.autosave_p95_ms.toFixed(2)}ms`;
}

function minimumHardwareStatus(env, full) {
  return env?.host?.is_target_minimum_8gb_no_discrete_gpu && full?.status === "PASS" ? "PASS" : "BLOCKED";
}

function minimumHardwareNote(env) {
  const memory = env ? (env.host.total_memory_bytes / 1024 ** 3).toFixed(1) : "unknown";
  return `Captured host=${memory} GiB; minimum-host match=${env?.host?.is_target_minimum_8gb_no_discrete_gpu ?? false}`;
}

function environmentLines(env) {
  if (!env) return "- 环境证据缺失。\n";
  const gpu = env.host.gpu.map((item) => item.name).join(", ") || "检测受限";
  return [
    `- OS：${env.host.platform} ${env.host.release} ${env.host.architecture}`,
    `- CPU：${env.host.cpu}；${env.host.logical_processors} 逻辑处理器`,
    `- 内存：${(env.host.total_memory_bytes / 1024 ** 3).toFixed(1)} GiB；采集时空闲 ${(env.host.free_memory_bytes_at_capture / 1024 ** 3).toFixed(1)} GiB`,
    `- GPU：${gpu}`,
    `- Node ${env.runtimes.node}；npm ${env.runtimes.npm}; Electron ${env.runtimes.electron_package}; electron-builder ${env.runtimes.electron_builder}`,
    `- better-sqlite3 ${env.runtimes.better_sqlite3}；SQLite ${env.runtimes.sqlite}；yauzl ${env.runtimes.yauzl}；yazl ${env.runtimes.yazl}`,
    `- Ollama：${env.runtimes.ollama_service.available ? env.runtimes.ollama_service.version : "未连接"}`,
    `- 许可证：Electron/electron-builder/better-sqlite3/yauzl/yazl 为 MIT；SQLite 为 public domain；模型许可证不推断。`,
  ].join("\n") + "\n";
}

function faultLines(value) {
  if (!value) return "- 未生成故障注入证据。\n";
  return value.scenarios.map((item) => `- ${item.scenario}: **${item.passed ? "PASS" : "FAIL"}** — ${item.observed}`).join("\n") + "\n";
}

function failureLines(gateList, faultEvidence) {
  const blockedOrFailed = gateList.filter((item) => item.status !== "PASS").map((item) => `- ${item.status} — ${item.name}: ${item.evidence}`);
  const selectedScenarios = new Set(["during_transaction", "during_backup", "during_restore"]);
  const samples = faultEvidence?.expected_failure_samples?.filter((item) => selectedScenarios.has(item.scenario)).map((item) => `- 预期失败样例 ${item.scenario}: ${item.rejected_or_recovered_artifact}`) ?? [];
  return [...blockedOrFailed, ...samples].join("\n") + "\n";
}

function escapeTable(value) {
  return String(value ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");
}
