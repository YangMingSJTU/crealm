import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import yazl from "yazl";
import Database from "better-sqlite3";
import { backupDatabaseAtomic, fileSha256, workspacePaths } from "./workspace.mjs";
import { validateArchiveEntries } from "./security.mjs";

const EXPECTED_ENTRIES = new Set(["manifest.json", "workspace.sqlite3"]);

export async function createWorkspaceBackup(database, targetPath, metadata = {}) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const partialPath = `${targetPath}.partial`;
  const snapshotPath = `${targetPath}.snapshot.sqlite3`;
  const manifestPath = `${targetPath}.manifest.json`;
  fs.rmSync(partialPath, { force: true });
  fs.rmSync(snapshotPath, { force: true });
  fs.rmSync(manifestPath, { force: true });
  try {
    await backupDatabaseAtomic(database, snapshotPath, metadata.backupOptions);
    const manifest = {
      format_version: 1,
      schema_version: database.pragma("user_version", { simple: true }),
      app_version: metadata.appVersion ?? "validation",
      workspace_id: metadata.workspaceId ?? "validation-workspace",
      created_at: new Date().toISOString(),
      files: [{
        path: "workspace.sqlite3",
        bytes: fs.statSync(snapshotPath).size,
        sha256: fileSha256(snapshotPath),
      }],
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await writeZip64(partialPath, manifestPath, snapshotPath);
    await inspectWorkspaceBackup(partialPath);
    fs.rmSync(targetPath, { force: true });
    fs.renameSync(partialPath, targetPath);
    return { targetPath, manifest };
  } catch (error) {
    fs.rmSync(partialPath, { force: true });
    throw error;
  } finally {
    fs.rmSync(snapshotPath, { force: true });
    fs.rmSync(manifestPath, { force: true });
  }
}

export async function inspectWorkspaceBackup(backupPath, limits = {}) {
  const entries = await listZipEntries(backupPath);
  validateArchiveEntries(entries, {
    maxEntries: limits.maxEntries ?? 10,
    maxUncompressedBytes: limits.maxUncompressedBytes ?? 4 * 1024 ** 3,
    maxCompressionRatio: limits.maxCompressionRatio ?? 100,
  });
  const names = new Set(entries.map((entry) => entry.fileName));
  if (names.size !== EXPECTED_ENTRIES.size || [...names].some((name) => !EXPECTED_ENTRIES.has(name))) {
    throw new Error("backup_entry_set_invalid");
  }
  return entries;
}

export async function restoreWorkspaceBackup(backupPath, newRoot, limits = {}) {
  await inspectWorkspaceBackup(backupPath, limits);
  const paths = workspacePaths(newRoot);
  if (fs.existsSync(paths.root)) throw new Error("restore_target_exists");
  const stagingRoot = `${paths.root}.restoring`;
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  fs.mkdirSync(stagingRoot, { recursive: true });
  try {
    await extractExpectedEntries(backupPath, stagingRoot);
    const manifestPath = path.join(stagingRoot, "manifest.json");
    const databasePath = path.join(stagingRoot, "workspace.sqlite3");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const declared = manifest?.files?.find((entry) => entry.path === "workspace.sqlite3");
    if (!declared || declared.bytes !== fs.statSync(databasePath).size || declared.sha256 !== fileSha256(databasePath)) {
      throw new Error("backup_hash_mismatch");
    }
    const probe = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      if (probe.pragma("integrity_check", { simple: true }) !== "ok" || probe.pragma("foreign_key_check").length !== 0) {
        throw new Error("backup_database_integrity_failed");
      }
    } finally {
      probe.close();
    }
    fs.renameSync(manifestPath, path.join(stagingRoot, "backup-manifest.json"));
    fs.renameSync(stagingRoot, paths.root);
    return { paths, manifest };
  } catch (error) {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

function writeZip64(targetPath, manifestPath, snapshotPath) {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    const output = fs.createWriteStream(targetPath, { flags: "wx" });
    output.on("close", resolve);
    output.on("error", reject);
    zip.outputStream.on("error", reject);
    zip.outputStream.pipe(output);
    zip.addFile(manifestPath, "manifest.json", { compress: false });
    zip.addFile(snapshotPath, "workspace.sqlite3", { compress: false });
    zip.end({ forceZip64Format: true });
  });
}

function openZip(filePath, options = {}) {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, validateEntrySizes: true, ...options }, (error, zip) => {
      if (error) reject(error);
      else resolve(zip);
    });
  });
}

async function listZipEntries(filePath) {
  const zip = await openZip(filePath);
  return new Promise((resolve, reject) => {
    const entries = [];
    zip.on("entry", (entry) => {
      entries.push({
        fileName: entry.fileName,
        compressedSize: entry.compressedSize,
        uncompressedSize: entry.uncompressedSize,
      });
      zip.readEntry();
    });
    zip.on("end", () => resolve(entries));
    zip.on("error", reject);
    zip.readEntry();
  });
}

async function extractExpectedEntries(filePath, targetRoot) {
  const zip = await openZip(filePath);
  return new Promise((resolve, reject) => {
    zip.on("entry", (entry) => {
      if (!EXPECTED_ENTRIES.has(entry.fileName)) {
        zip.close();
        reject(new Error("backup_entry_set_invalid"));
        return;
      }
      zip.openReadStream(entry, async (error, input) => {
        if (error) {
          reject(error);
          return;
        }
        try {
          await pipeline(input, fs.createWriteStream(path.join(targetRoot, entry.fileName), { flags: "wx" }));
          zip.readEntry();
        } catch (pipelineError) {
          reject(pipelineError);
        }
      });
    });
    zip.on("end", resolve);
    zip.on("error", reject);
    zip.readEntry();
  });
}
