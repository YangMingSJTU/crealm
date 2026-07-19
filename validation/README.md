# Crealm 1.0 technical validation shell

This directory is deliberately isolated from product implementation. It proves
or blocks the technical gates defined by the local-first architecture baseline:

- unsigned install, upgrade, uninstall, and workspace retention;
- SQLite capacity, latency, backup, restore, and integrity;
- six process-termination fault points;
- local AI discovery, timeout, cancellation, stale-result, and error contracts;
- Markdown, IPC, loopback URL, archive, path, and log security boundaries.

It does **not** implement materials, creation flows, editors, or other product
features. The Electron window only reports validation-shell and workspace
status.

## Reproduce

Requirements: Windows x64, Node.js 24.x, npm 11.x, PowerShell 7, and enough free
space for the selected dataset. Ollama is optional; when unavailable the live AI
gate is recorded as blocked rather than passed.

```powershell
Set-Location validation
npm ci --cache .npm-cache
npm run validate:quick
npm run validate:full
```

The full profile creates 10,000 material-shaped rows, 2,000 asset-shaped rows,
two variants per asset, and 100 versions per variant. Generated databases stay
under `validation/.tmp/` and are ignored by Git. Stable JSON evidence and the
summary are written under `validation/evidence/`.

To build and exercise the unsigned installer matrix in a disposable local
directory:

```powershell
npm run dist:matrix
npm run test:lifecycle
```

The lifecycle script only installs/uninstalls **Crealm Validation Shell**. It
never targets a production Crealm installation. A signed-package pass requires
a configured Windows signing identity; an unsigned pass does not satisfy that
gate.

## Exit semantics

- `PASS`: the invariant was measured in the named environment.
- `FAIL`: the invariant was exercised and violated.
- `BLOCKED`: required equipment, runtime, signing identity, or package evidence
  was absent. Blocked gates are never inferred as passing.

The overall result is `Ready` only when every required gate passes, including an
8 GB machine without a discrete GPU and a signed Windows installer lifecycle.
