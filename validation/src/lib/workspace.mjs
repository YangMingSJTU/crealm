import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";

export const SCHEMA_VERSION = 1;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS lifecycle_marker (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    marker TEXT NOT NULL,
    app_version TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS materials (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source_name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS material_fts USING fts5(
    material_id UNINDEXED,
    title,
    body,
    tokenize = 'unicode61'
  );
  CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS variants (
    id INTEGER PRIMARY KEY,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    UNIQUE(asset_id, kind)
  );
  CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY,
    variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    body TEXT NOT NULL,
    body_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(variant_id, revision)
  );
  CREATE TABLE IF NOT EXISTS draft_heads (
    variant_id INTEGER PRIMARY KEY REFERENCES variants(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    body TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

export function workspacePaths(root) {
  const resolvedRoot = path.resolve(root);
  return {
    root: resolvedRoot,
    database: path.join(resolvedRoot, "workspace.sqlite3"),
    manifest: path.join(resolvedRoot, "workspace.json"),
    recovery: path.join(resolvedRoot, "recovery"),
  };
}

export function openWorkspace(root, options = {}) {
  const paths = workspacePaths(root);
  if (!options.readonly) {
    fs.mkdirSync(paths.root, { recursive: true });
    fs.mkdirSync(paths.recovery, { recursive: true });
  }

  const database = new Database(paths.database, {
    readonly: Boolean(options.readonly),
    fileMustExist: Boolean(options.readonly),
    timeout: options.timeoutMs ?? 5_000,
  });
  database.pragma("foreign_keys = ON");
  database.pragma("busy_timeout = 5000");

  if (!options.readonly) {
    database.pragma("journal_mode = WAL");
    database.pragma("synchronous = FULL");
    database.exec(SCHEMA);
    database.pragma(`user_version = ${SCHEMA_VERSION}`);
    writeManifest(paths.manifest);
  }

  return { database, paths };
}

function writeManifest(manifestPath) {
  const nextPath = `${manifestPath}.partial`;
  const manifest = {
    format_version: 1,
    schema_version: SCHEMA_VERSION,
    workspace_id: "validation-workspace",
  };
  fs.writeFileSync(nextPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.renameSync(nextPath, manifestPath);
}

export function setLifecycleMarker(database, marker, appVersion) {
  const current = database.prepare("SELECT revision FROM lifecycle_marker WHERE id = 1").get();
  const revision = (current?.revision ?? 0) + 1;
  database.prepare(`
    INSERT INTO lifecycle_marker(id, marker, app_version, revision, updated_at)
    VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      marker = excluded.marker,
      app_version = excluded.app_version,
      revision = excluded.revision,
      updated_at = excluded.updated_at
  `).run(marker, appVersion, revision, new Date().toISOString());
  return revision;
}

export function getLifecycleMarker(database) {
  return database.prepare("SELECT marker, app_version, revision, updated_at FROM lifecycle_marker WHERE id = 1").get() ?? null;
}

export function contentSha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export async function backupDatabaseAtomic(database, targetPath, options = {}) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const partialPath = `${targetPath}.partial`;
  fs.rmSync(partialPath, { force: true });
  try {
    await database.backup(partialPath, {
      progress(info) {
        options.onProgress?.(info);
        return options.pagesPerIteration ?? 64;
      },
    });
    const probe = new Database(partialPath, { readonly: true, fileMustExist: true });
    try {
      const integrity = probe.pragma("integrity_check", { simple: true });
      const foreignKeys = probe.pragma("foreign_key_check");
      if (integrity !== "ok" || foreignKeys.length !== 0) {
        throw new Error(`backup_integrity_failed:${integrity}`);
      }
    } finally {
      probe.close();
    }
    fs.rmSync(targetPath, { force: true });
    fs.renameSync(partialPath, targetPath);
    return targetPath;
  } catch (error) {
    fs.rmSync(partialPath, { force: true });
    throw error;
  }
}

export function restoreDatabaseAsNewWorkspace(backupPath, newRoot) {
  const paths = workspacePaths(newRoot);
  if (fs.existsSync(paths.root)) {
    throw new Error("restore_target_exists");
  }
  const stagingRoot = `${paths.root}.restoring`;
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  fs.mkdirSync(stagingRoot, { recursive: true });
  const stagingDatabase = path.join(stagingRoot, "workspace.sqlite3");
  try {
    fs.copyFileSync(backupPath, stagingDatabase);
    const probe = new Database(stagingDatabase, { readonly: true, fileMustExist: true });
    try {
      const integrity = probe.pragma("integrity_check", { simple: true });
      const foreignKeys = probe.pragma("foreign_key_check");
      if (integrity !== "ok" || foreignKeys.length !== 0) {
        throw new Error(`restore_integrity_failed:${integrity}`);
      }
    } finally {
      probe.close();
    }
    fs.renameSync(stagingRoot, paths.root);
    return paths;
  } catch (error) {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

export function databaseSummary(database) {
  const count = (table) => database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
  return {
    materials: count("materials"),
    assets: count("assets"),
    variants: count("variants"),
    versions: count("versions"),
    draft_heads: count("draft_heads"),
    integrity_check: database.pragma("integrity_check", { simple: true }),
    foreign_key_violations: database.pragma("foreign_key_check").length,
    user_version: database.pragma("user_version", { simple: true }),
  };
}

export function fileSha256(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}
