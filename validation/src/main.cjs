const path = require("node:path");
const { app, BrowserWindow, ipcMain, session } = require("electron");

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

async function validationWorkspace() {
  const { openWorkspace } = await import("./lib/workspace.mjs");
  const root = process.env.CREALM_VALIDATION_DATA_ROOT
    ? path.resolve(process.env.CREALM_VALIDATION_DATA_ROOT)
    : path.join(app.getPath("userData"), "workspaces", "default.crealm");
  return openWorkspace(root);
}

async function runHeadlessCommand() {
  const seed = argumentValue("--validation-seed");
  const verify = argumentValue("--validation-verify");
  if (!seed && !verify) return false;
  const { database, paths } = await validationWorkspace();
  const { getLifecycleMarker, setLifecycleMarker } = await import("./lib/workspace.mjs");
  try {
    if (seed) {
      setLifecycleMarker(database, seed, app.getVersion());
      process.stdout.write(`${JSON.stringify({ action: "seed", marker: seed, appVersion: app.getVersion(), workspace: paths.root })}\n`);
      app.exit(0);
      return true;
    }
    const marker = getLifecycleMarker(database);
    const passed = marker?.marker === verify;
    process.stdout.write(`${JSON.stringify({ action: "verify", expected: verify, observed: marker, appVersion: app.getVersion(), passed })}\n`);
    app.exit(passed ? 0 : 42);
    return true;
  } finally {
    database.close();
  }
}

async function createWindow() {
  const { database, paths } = await validationWorkspace();
  const { getLifecycleMarker } = await import("./lib/workspace.mjs");
  const status = {
    purpose: "technical-validation-only",
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    workspace: paths.root,
    marker: getLifecycleMarker(database),
  };
  database.close();

  ipcMain.handle("validation:get-status", (_event, payload) => {
    if (payload != null && (typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length > 0)) {
      throw new Error("ipc_payload_denied");
    }
    return status;
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));

  const window = new BrowserWindow({
    width: 760,
    height: 520,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  await window.loadFile(path.join(__dirname, "renderer", "index.html"));
  window.show();
}

app.whenReady().then(async () => {
  if (await runHeadlessCommand()) return;
  await createWindow();
});

app.on("window-all-closed", () => app.quit());
