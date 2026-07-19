import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createWorkspaceBackup, restoreWorkspaceBackup } from "../src/lib/backup-format.mjs";
import { contentSha256, databaseSummary, openWorkspace } from "../src/lib/workspace.mjs";
import { percentile, tempRoot, writeEvidence } from "../src/lib/evidence.mjs";

const profileName = argument("--profile") ?? "quick";
const profiles = {
  quick: { materials: 500, assets: 100, variantsPerAsset: 2, versionsPerVariant: 10, searchRuns: 40, saveRuns: 40 },
  full: { materials: 10_000, assets: 2_000, variantsPerAsset: 2, versionsPerVariant: 100, searchRuns: 200, saveRuns: 200 },
};
const profile = profiles[profileName];
if (!profile) throw new Error(`unknown_profile:${profileName}`);

const root = path.join(tempRoot, `capacity-${profileName}`);
const restoredRoot = path.join(tempRoot, `capacity-${profileName}-restored`);
const backupPath = path.join(tempRoot, `capacity-${profileName}.crealm-backup`);
fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(restoredRoot, { recursive: true, force: true });
fs.rmSync(`${restoredRoot}.restoring`, { recursive: true, force: true });
fs.rmSync(backupPath, { force: true });

const { database, paths } = openWorkspace(root);
const datasetStarted = performance.now();
seedDataset(database, profile);
database.pragma("wal_checkpoint(TRUNCATE)");
const datasetMs = performance.now() - datasetStarted;
const expected = databaseSummary(database);

const search = database.prepare("SELECT material_id FROM material_fts WHERE material_fts MATCH ? LIMIT 20");
const searchDurations = measure(profile.searchRuns, () => search.all("故障"));
const update = database.prepare(`
  UPDATE draft_heads SET body = ?, revision = revision + 1, updated_at = ?
  WHERE variant_id = 1 AND revision = ?
`);
let revision = database.prepare("SELECT revision FROM draft_heads WHERE variant_id = 1").get().revision;
const saveDurations = measure(profile.saveRuns, () => {
  const result = update.run(`autosave-${revision}`, new Date().toISOString(), revision);
  if (result.changes !== 1) throw new Error("autosave_cas_failed");
  revision += 1;
});

const backupStarted = performance.now();
const backup = await createWorkspaceBackup(database, backupPath, { appVersion: "validation" });
const backupMs = performance.now() - backupStarted;
database.close();

const coldProcessStarted = performance.now();
const cold = spawnSync(process.execPath, [path.join(import.meta.dirname, "cold-open-worker.mjs"), paths.database], {
  encoding: "utf8",
  timeout: 30_000,
  windowsHide: true,
});
const coldProcessMs = performance.now() - coldProcessStarted;
if (cold.status !== 0) throw new Error(`cold_open_failed:${cold.stderr}`);
const coldResult = JSON.parse(cold.stdout);

const restoreStarted = performance.now();
const restored = await restoreWorkspaceBackup(backupPath, restoredRoot);
const restoreMs = performance.now() - restoreStarted;
const restoredWorkspace = openWorkspace(restored.paths.root, { readonly: true });
const observed = databaseSummary(restoredWorkspace.database);
restoredWorkspace.database.close();

const countsMatch = ["materials", "assets", "variants", "versions", "draft_heads"].every((key) => expected[key] === observed[key]);
const metrics = {
  dataset_generation_ms: datasetMs,
  cold_open_and_count_ms: coldResult.open_and_count_ms,
  cold_process_total_ms: coldProcessMs,
  search_p95_ms: percentile(searchDurations, 95),
  autosave_p95_ms: percentile(saveDurations, 95),
  backup_ms: backupMs,
  restore_ms: restoreMs,
  database_bytes: fs.statSync(paths.database).size,
  backup_bytes: fs.statSync(backupPath).size,
  peak_rss_bytes: process.resourceUsage().maxRSS * 1024,
};
const assertions = {
  counts_match_after_restore: countsMatch,
  integrity_check: observed.integrity_check === "ok",
  foreign_keys_valid: observed.foreign_key_violations === 0,
  backup_sha256_matches_restored_database: backup.manifest.files[0].sha256 === restored.manifest.files[0].sha256,
  cold_start_lte_5000ms: metrics.cold_process_total_ms <= 5_000,
  search_p95_lte_200ms: metrics.search_p95_ms <= 200,
  autosave_p95_lte_100ms: metrics.autosave_p95_ms <= 100,
};
const evidence = {
  generated_at: new Date().toISOString(),
  profile: profileName,
  dataset: profile,
  expected_counts: expected,
  restored_counts: observed,
  metrics,
  assertions,
  status: Object.values(assertions).every(Boolean) ? "PASS" : "FAIL",
  scope: profileName === "full"
    ? "Measured on the current reference host only; this does not satisfy the 8 GB/no-discrete-GPU gate."
    : "Quick smoke profile; not a capacity commitment.",
};
writeEvidence(`capacity-${profileName}.json`, evidence);
process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
if (evidence.status !== "PASS") process.exitCode = 1;

function seedDataset(database, selectedProfile) {
  const insertMaterial = database.prepare("INSERT INTO materials(id, title, body, source_name, created_at) VALUES (?, ?, ?, ?, ?)");
  const insertFts = database.prepare("INSERT INTO material_fts(material_id, title, body) VALUES (?, ?, ?)");
  const insertAsset = database.prepare("INSERT INTO assets(id, title, status, created_at) VALUES (?, ?, 'draft', ?)");
  const insertVariant = database.prepare("INSERT INTO variants(id, asset_id, kind) VALUES (?, ?, ?)");
  const insertVersion = database.prepare("INSERT INTO versions(id, variant_id, revision, body, body_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)");
  const insertHead = database.prepare("INSERT INTO draft_heads(variant_id, revision, body, updated_at) VALUES (?, ?, ?, ?)");
  const now = "2026-07-20T00:00:00.000Z";
  const bodySuffix = " 技术复盘 故障恢复 数据一致性 本地工作区 ".repeat(8);
  const versionTemplates = new Map();

  database.transaction(() => {
    for (let id = 1; id <= selectedProfile.materials; id += 1) {
      const title = `素材 ${id} 故障验证`;
      const body = `material-${id}${bodySuffix}`;
      insertMaterial.run(id, title, body, `fixture-${id}.md`, now);
      insertFts.run(id, title, body);
    }
    let variantId = 0;
    let versionId = 0;
    for (let assetId = 1; assetId <= selectedProfile.assets; assetId += 1) {
      insertAsset.run(assetId, `asset-${assetId}`, now);
      for (let kindIndex = 0; kindIndex < selectedProfile.variantsPerAsset; kindIndex += 1) {
        variantId += 1;
        insertVariant.run(variantId, assetId, `kind-${kindIndex}`);
        for (let revisionNumber = 1; revisionNumber <= selectedProfile.versionsPerVariant; revisionNumber += 1) {
          versionId += 1;
          if (!versionTemplates.has(revisionNumber)) {
            const template = `revision-${revisionNumber}${bodySuffix}`;
            versionTemplates.set(revisionNumber, { body: template, sha256: contentSha256(template) });
          }
          const version = versionTemplates.get(revisionNumber);
          insertVersion.run(versionId, variantId, revisionNumber, version.body, version.sha256, now);
        }
        const head = versionTemplates.get(selectedProfile.versionsPerVariant);
        insertHead.run(variantId, selectedProfile.versionsPerVariant, head.body, now);
      }
    }
  })();
}

function measure(iterations, callback) {
  const durations = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now();
    callback();
    durations.push(performance.now() - started);
  }
  return durations;
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}
