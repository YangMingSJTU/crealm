const { spawnSync } = require("node:child_process");
const electron = require("electron");

const result = spawnSync(electron, process.argv.slice(2), {
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  stdio: "inherit",
  windowsHide: true,
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);
