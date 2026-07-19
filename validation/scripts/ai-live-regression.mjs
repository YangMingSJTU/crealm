import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { LocalAIAdapter } from "../src/lib/ai-adapter.mjs";
import { writeEvidence } from "../src/lib/evidence.mjs";

const fixtures = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../tests/fixtures/ai-facts.json"), "utf8"));
const adapter = new LocalAIAdapter({
  baseUrl: "http://127.0.0.1:11434",
  probeTimeoutMs: 1_000,
  firstChunkTimeoutMs: 30_000,
  idleTimeoutMs: 120_000,
  totalTimeoutMs: 300_000,
  maxContextBytes: 64 * 1024,
});

let probe;
let probeError;
const probeAttempts = [];
for (let attempt = 1; attempt <= 2 && !probe; attempt += 1) {
  try {
    probe = await adapter.probe();
    probeAttempts.push({ attempt, status: "PASS" });
  } catch (error) {
    probeError = error;
    probeAttempts.push({ attempt, status: "FAIL", error_code: error.code ?? "unknown" });
    if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}
try {
  if (!probe) throw probeError;
} catch (error) {
  const evidence = {
    generated_at: new Date().toISOString(),
    status: ["unavailable", "no_model", "ambiguous_model"].includes(error.code) ? "BLOCKED" : "FAIL",
    gate: "20-fixture live local-AI fact preservation",
    blocker: error.code ?? "unavailable",
    note: "Both strict 1-second probe attempts failed. No live result is inferred; mock contract tests remain separate evidence.",
    probe_attempts: probeAttempts,
    samples_executed: 0,
  };
  writeEvidence("ai-live.json", evidence);
  process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  process.exit(evidence.status === "FAIL" ? 1 : 0);
}

const results = [];
for (const fixture of fixtures) {
  const factLine = `${fixture.date}，${fixture.subject} 的记录值依次为 ${fixture.numbers.join("、")}。`;
  try {
    const result = await adapter.generate({
      operation: "rewrite",
      selectedContext: [{ id: fixture.id, text: factLine }],
      instruction: "只用一行逐字保留日期、主体和全部数字，不增加事实、序号或评价。",
      baseRevision: 1,
      getCurrentRevision: () => 1,
    });
    const expectedTokens = [fixture.date, fixture.subject, ...fixture.numbers];
    const missing = expectedTokens.filter((token) => !result.text.includes(token));
    const expectedNumbers = new Set([fixture.date, ...fixture.numbers]);
    const observedNumbers = result.text.match(/\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)?%?/g) ?? [];
    const unexpectedNumbers = [...new Set(observedNumbers.filter((token) => !expectedNumbers.has(token)))];
    results.push({
      sample_id: fixture.id,
      passed: missing.length === 0 && unexpectedNumbers.length === 0,
      missing_tokens: missing,
      unexpected_numbers: unexpectedNumbers,
      output_sha256: crypto.createHash("sha256").update(result.text).digest("hex"),
      output_bytes: Buffer.byteLength(result.text, "utf8"),
    });
  } catch (error) {
    results.push({ sample_id: fixture.id, passed: false, error_code: error.code ?? "unknown" });
  }
}

const evidence = {
  generated_at: new Date().toISOString(),
  status: results.every((result) => result.passed) ? "PASS" : "FAIL",
  runtime: { runtime: probe.runtime, version: probe.version, model: probe.model },
  probe_attempts: probeAttempts,
  gate: "20-fixture live local-AI fact preservation",
  samples_executed: results.length,
  samples_passed: results.filter((result) => result.passed).length,
  results,
  privacy: "Evidence stores hashes, byte counts, and synthetic failure tokens; prompts and model output are not persisted.",
};
writeEvidence("ai-live.json", evidence);
process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
if (evidence.status !== "PASS") process.exitCode = 1;
