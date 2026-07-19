# Crealm 1.0 技术验证证据

**结论：Needs Revision**。只有所有必需门禁均为 PASS 才可转 Ready；BLOCKED 不推测为通过。

## 环境与固定版本

- OS：win32 10.0.26200 x64
- CPU：12th Gen Intel(R) Core(TM) i5-12600KF；16 逻辑处理器
- 内存：15.7 GiB；采集时空闲 1.9 GiB
- GPU：NVIDIA GeForce RTX 3060 Ti, OrayIddDriver Device
- Node v24.14.0；npm 11.9.0; Electron 43.1.0; electron-builder 26.15.3
- better-sqlite3 12.11.1；SQLite 3.53.2；yauzl 3.4.0；yazl 3.3.1
- Ollama：未连接
- 许可证：Electron/electron-builder/better-sqlite3/yauzl/yazl 为 MIT；SQLite 为 public domain；模型许可证不推断。

## 门禁矩阵

| 验证项 | 状态 | 证据摘要 |
| --- | --- | --- |
| Automated unit and contract suite | **PASS** | AI mock contracts, security boundaries, SQLite persistence/backup |
| Full reference-host capacity profile | **PASS** | cold=153.1ms, search p95=0.00ms, autosave p95=2.67ms |
| Six deterministic process-termination faults | **PASS** | 6/6 passed |
| Unsigned install/upgrade/uninstall retention | **PASS** | 3/3 steps passed; workspace retained=true |
| Signed Windows installer lifecycle | **BLOCKED** | No valid Authenticode signature on both installers. |
| 8 GB host without a discrete GPU | **BLOCKED** | Captured host=15.7 GiB; minimum-host match=false |
| Live Ollama 20-fixture AI regression | **PASS** | 20/20 passed; blocker=none |

## 六类故障注入

- before_save: **PASS** — No transaction started; last committed marker remained readable.
- during_transaction: **PASS** — Uncommitted marker was rolled back; baseline remained readable.
- after_commit: **PASS** — Committed marker survived immediate process termination.
- during_backup: **PASS** — Active DB and last stable backup remained valid; partial backup was not published.
- during_restore: **PASS** — Active workspace remained valid; incomplete staging directory was not promoted.
- during_migration: **PASS** — Schema transaction rolled back to version 1; migration table was absent.

## 失败样例与阻塞

- BLOCKED — Signed Windows installer lifecycle: No valid Authenticode signature on both installers.
- BLOCKED — 8 GB host without a discrete GPU: Captured host=15.7 GiB; minimum-host match=false
- 预期失败样例 during_transaction: Uncommitted marker was rolled back; baseline remained readable.
- 预期失败样例 during_backup: Active DB and last stable backup remained valid; partial backup was not published.
- 预期失败样例 during_restore: Active workspace remained valid; incomplete staging directory was not promoted.

## 复现

```powershell
Set-Location validation
npm ci --cache .npm-cache
npm run validate:quick
npm run validate:full
npm run dist:matrix
npm run test:lifecycle
```

安装生命周期脚本只操作 `Crealm Validation Shell` 和 `validation/.tmp/installer-lifecycle/`。实时 AI 输出不写入证据文件，只保留哈希、字节数和合成样例的缺失/异常 token。
