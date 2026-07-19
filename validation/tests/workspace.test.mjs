import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  backupDatabaseAtomic,
  databaseSummary,
  getLifecycleMarker,
  openWorkspace,
  restoreDatabaseAsNewWorkspace,
  setLifecycleMarker,
} from "../src/lib/workspace.mjs";
import { tempRoot } from "../src/lib/evidence.mjs";

function freshRoot(name) {
  const root = path.join(tempRoot, "unit", name);
  fs.rmSync(root, { recursive: true, force: true });
  return root;
}

test("committed lifecycle marker survives close and reopen", () => {
  const root = freshRoot("marker");
  const first = openWorkspace(root);
  setLifecycleMarker(first.database, "retained-value", "0.1.0");
  first.database.close();

  const reopened = openWorkspace(root);
  assert.equal(getLifecycleMarker(reopened.database).marker, "retained-value");
  assert.equal(databaseSummary(reopened.database).integrity_check, "ok");
  reopened.database.close();
});

test("failed compare-and-swap does not overwrite a newer draft", () => {
  const root = freshRoot("cas");
  const { database } = openWorkspace(root);
  database.exec(`
    INSERT INTO assets(id, title, status, created_at) VALUES (1, 'A', 'draft', '2026-01-01');
    INSERT INTO variants(id, asset_id, kind) VALUES (1, 1, 'main');
    INSERT INTO draft_heads(variant_id, revision, body, updated_at) VALUES (1, 2, 'newer', '2026-01-01');
  `);
  const result = database.prepare(`
    UPDATE draft_heads SET revision = revision + 1, body = ?, updated_at = ?
    WHERE variant_id = ? AND revision = ?
  `).run("stale overwrite", new Date().toISOString(), 1, 1);
  assert.equal(result.changes, 0);
  assert.equal(database.prepare("SELECT body FROM draft_heads WHERE variant_id = 1").get().body, "newer");
  database.close();
});

test("online backup restores as a new workspace with integrity", async () => {
  const sourceRoot = freshRoot("backup-source");
  const backupPath = path.join(tempRoot, "unit", "snapshot.sqlite3");
  const restoredRoot = freshRoot("backup-restored");
  fs.rmSync(backupPath, { force: true });
  fs.rmSync(restoredRoot, { recursive: true, force: true });

  const source = openWorkspace(sourceRoot);
  setLifecycleMarker(source.database, "backup-value", "0.1.0");
  await backupDatabaseAtomic(source.database, backupPath);
  source.database.close();

  restoreDatabaseAsNewWorkspace(backupPath, restoredRoot);
  const restored = openWorkspace(restoredRoot, { readonly: true });
  assert.equal(getLifecycleMarker(restored.database).marker, "backup-value");
  assert.deepEqual(databaseSummary(restored.database), {
    materials: 0,
    assets: 0,
    variants: 0,
    versions: 0,
    draft_heads: 0,
    integrity_check: "ok",
    foreign_key_violations: 0,
    user_version: 1,
  });
  restored.database.close();
});
