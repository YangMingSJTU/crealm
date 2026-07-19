import { performance } from "node:perf_hooks";
import Database from "better-sqlite3";

const databasePath = process.argv[2];
const started = performance.now();
const database = new Database(databasePath, { readonly: true, fileMustExist: true });
database.pragma("foreign_keys = ON");
const summary = {
  materials: database.prepare("SELECT COUNT(*) AS count FROM materials").get().count,
  assets: database.prepare("SELECT COUNT(*) AS count FROM assets").get().count,
  variants: database.prepare("SELECT COUNT(*) AS count FROM variants").get().count,
  versions: database.prepare("SELECT COUNT(*) AS count FROM versions").get().count,
};
database.close();
process.stdout.write(`${JSON.stringify({ open_and_count_ms: performance.now() - started, summary })}\n`);
