import fs from "node:fs";
import path from "node:path";

export const validationRoot = path.resolve(import.meta.dirname, "../..");
export const evidenceRoot = path.join(validationRoot, "evidence");
export const tempRoot = path.join(validationRoot, ".tmp");

export function ensureEvidenceDirectories() {
  fs.mkdirSync(evidenceRoot, { recursive: true });
  fs.mkdirSync(tempRoot, { recursive: true });
}

export function writeEvidence(fileName, value) {
  ensureEvidenceDirectories();
  const target = path.join(evidenceRoot, fileName);
  const partial = `${target}.partial`;
  fs.writeFileSync(partial, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(partial, target);
  return target;
}

export function readEvidence(fileName) {
  return JSON.parse(fs.readFileSync(path.join(evidenceRoot, fileName), "utf8"));
}

export function percentile(values, percentileValue) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil((percentileValue / 100) * sorted.length) - 1);
  return sorted[index];
}
