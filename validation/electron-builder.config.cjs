const path = require("node:path");

const version = process.env.CREALM_VALIDATION_BUILD_VERSION || "0.1.0";

module.exports = {
  appId: "ai.multica.crealm.validation",
  productName: "Crealm Validation Shell",
  copyright: "Copyright 2026 Crealm validation contributors",
  directories: {
    output: path.join("dist", version),
  },
  files: [
    "src/**/*",
    "package.json",
    "node_modules/better-sqlite3/**/*",
    "node_modules/bindings/**/*",
    "node_modules/file-uri-to-path/**/*",
    "node_modules/yauzl/**/*",
    "node_modules/yazl/**/*",
  ],
  extraMetadata: {
    version,
    main: "src/main.cjs",
  },
  asar: true,
  asarUnpack: ["node_modules/better-sqlite3/**/*"],
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    perMachine: false,
    deleteAppDataOnUninstall: false,
    createDesktopShortcut: false,
    createStartMenuShortcut: false,
    runAfterFinish: false,
    artifactName: `Crealm-Validation-${version}-Setup.${"${ext}"}`,
  },
};
