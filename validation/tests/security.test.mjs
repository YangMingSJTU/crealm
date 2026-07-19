import assert from "node:assert/strict";
import test from "node:test";
import {
  assertIpcRequest,
  assertSafeLocalAiBaseUrl,
  escapeUntrustedMarkdown,
  normalizeArchiveEntryName,
  sanitizeLogEvent,
  validateArchiveEntries,
  validateWorkspaceChildPath,
} from "../src/lib/security.mjs";

test("untrusted Markdown is emitted as escaped text rather than executable HTML", () => {
  const payload = `<script>alert(1)</script><img src=x onerror="alert(2)">[x](javascript:alert(3))`;
  const rendered = escapeUntrustedMarkdown(payload);
  assert.doesNotMatch(rendered, /<script|<img/i);
  assert.match(rendered, /&lt;script&gt;/);
  assert.match(rendered, /javascript:/);
});

test("IPC accepts only the status allowlist and an empty payload", () => {
  assert.equal(assertIpcRequest("validation:get-status", {}), true);
  assert.throws(() => assertIpcRequest("workspace:delete", {}), /ipc_channel_denied/);
  assert.throws(() => assertIpcRequest("validation:get-status", { path: "C:\\Windows" }), /ipc_payload_denied/);
});

test("AI base URL is restricted to explicit IPv4 loopback with no redirectable path", () => {
  assert.equal(assertSafeLocalAiBaseUrl("http://127.0.0.1:11434"), "http://127.0.0.1:11434");
  for (const value of [
    "http://localhost:11434",
    "http://192.168.1.20:11434",
    "https://127.0.0.1:11434",
    "http://user:pass@127.0.0.1:11434",
    "http://127.0.0.1:11434/proxy",
  ]) {
    assert.throws(() => assertSafeLocalAiBaseUrl(value));
  }
});

test("workspace child paths cannot escape the selected root", () => {
  const root = "D:\\workspace";
  assert.equal(validateWorkspaceChildPath(root, "exports\\draft.md"), "D:\\workspace\\exports\\draft.md");
  assert.throws(() => validateWorkspaceChildPath(root, "..\\outside.txt"), /workspace_path_denied/);
  assert.throws(() => validateWorkspaceChildPath(root, "D:\\outside.txt"), /workspace_path_denied/);
});

test("archive metadata rejects Zip Slip, absolute paths, Zip Bomb ratios, and size limits", () => {
  assert.equal(normalizeArchiveEntryName("data/workspace.sqlite3"), "data/workspace.sqlite3");
  for (const value of ["../evil.txt", "/absolute", "C:/absolute", "dir\\evil", "a/../../evil"]) {
    assert.throws(() => normalizeArchiveEntryName(value));
  }
  assert.throws(() => validateArchiveEntries([{ fileName: "data.bin", compressedSize: 1, uncompressedSize: 101 }]), /archive_compression_ratio/);
  assert.throws(() => validateArchiveEntries([{ fileName: "data.bin", compressedSize: 10, uncompressedSize: 1025 }], { maxUncompressedBytes: 1024 }), /archive_uncompressed_limit/);
  assert.throws(() => validateArchiveEntries(new Array(3).fill({ fileName: "data.bin", compressedSize: 1, uncompressedSize: 1 }), { maxEntries: 2 }), /archive_entry_limit/);
});

test("diagnostic logs drop prompts, selected context, output, and file paths", () => {
  const safe = sanitizeLogEvent({
    event: "ai_failed",
    model: "local-model",
    duration_ms: 10,
    error_code: "timeout",
    prompt: "private body",
    selected_context: "private material",
    result: "private result",
    path: "D:\\private\\file.md",
  });
  assert.deepEqual(safe, {
    event: "ai_failed",
    model: "local-model",
    duration_ms: 10,
    error_code: "timeout",
  });
});
