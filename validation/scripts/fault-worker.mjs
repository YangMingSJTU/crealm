import fs from "node:fs";
import path from "node:path";
import { openWorkspace } from "../src/lib/workspace.mjs";

const scenario = process.argv[2];
const root = process.argv[3];
const auxiliary = process.argv[4];
const { database, paths } = openWorkspace(root);

switch (scenario) {
  case "before_save":
    await stopAtFaultPoint("before_save");
    break;
  case "during_transaction":
    database.exec("BEGIN IMMEDIATE");
    database.prepare("UPDATE lifecycle_marker SET marker = 'uncommitted', revision = revision + 1 WHERE id = 1").run();
    await stopAtFaultPoint("during_transaction");
    break;
  case "after_commit":
    database.exec("BEGIN IMMEDIATE");
    database.prepare("UPDATE lifecycle_marker SET marker = 'after-commit', revision = revision + 1 WHERE id = 1").run();
    database.exec("COMMIT");
    await stopAtFaultPoint("after_commit");
    break;
  case "during_backup": {
    const partial = `${auxiliary}.partial`;
    fs.rmSync(partial, { force: true });
    let announced = false;
    await database.backup(partial, {
      progress() {
        if (!announced) {
          announced = true;
          process.stdout.write("FAULT_READY:during_backup\n");
        }
        return 1;
      },
    });
    fs.renameSync(partial, auxiliary);
    await stopAtFaultPoint("backup_unexpectedly_completed");
    break;
  }
  case "during_restore": {
    database.close();
    const stagingRoot = `${auxiliary}.restoring`;
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    fs.mkdirSync(stagingRoot, { recursive: true });
    const input = fs.createReadStream(paths.database, { highWaterMark: 4_096 });
    const output = fs.createWriteStream(path.join(stagingRoot, "workspace.sqlite3.partial"));
    input.once("data", (chunk) => {
      input.pause();
      output.write(chunk);
      process.stdout.write("FAULT_READY:during_restore\n");
    });
    await new Promise(() => {});
    break;
  }
  case "during_migration":
    database.exec("BEGIN IMMEDIATE");
    database.exec("CREATE TABLE migration_probe(id INTEGER PRIMARY KEY); PRAGMA user_version = 2;");
    await stopAtFaultPoint("during_migration");
    break;
  default:
    throw new Error(`unknown_fault_scenario:${scenario}`);
}

async function stopAtFaultPoint(name) {
  process.stdout.write(`FAULT_READY:${name}\n`);
  await new Promise(() => {});
}
