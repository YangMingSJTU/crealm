import path from "node:path";

const SAFE_LOG_KEYS = new Set([
  "event",
  "runtime",
  "model",
  "version",
  "duration_ms",
  "input_bytes",
  "output_bytes",
  "error_code",
  "sample_id",
  "sha256",
]);

export function escapeUntrustedMarkdown(markdown) {
  const escaped = String(markdown)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
  return `<pre>${escaped}</pre>`;
}

export function assertIpcRequest(channel, payload) {
  if (channel !== "validation:get-status") {
    throw new Error("ipc_channel_denied");
  }
  if (payload == null) return true;
  if (typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 0) {
    throw new Error("ipc_payload_denied");
  }
  return true;
}

export function assertSafeLocalAiBaseUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("ai_url_invalid");
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
    throw new Error("ai_url_not_loopback");
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("ai_url_has_unsafe_components");
  }
  if (!url.port) {
    throw new Error("ai_url_missing_port");
  }
  return url.origin;
}

export function validateWorkspaceChildPath(root, candidate) {
  const base = path.resolve(root);
  const resolved = path.resolve(base, candidate);
  const relative = path.relative(base, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("workspace_path_denied");
  }
  return resolved;
}

export function normalizeArchiveEntryName(name) {
  const value = String(name);
  if (!value || value.includes("\0") || value.includes("\\")) {
    throw new Error("archive_path_invalid");
  }
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    throw new Error("archive_path_absolute");
  }
  const normalized = path.posix.normalize(value);
  if (normalized === ".." || normalized.startsWith("../") || normalized !== value.replace(/^\.\//, "")) {
    throw new Error("archive_path_traversal");
  }
  return normalized;
}

export function validateArchiveEntries(entries, limits = {}) {
  const maxEntries = limits.maxEntries ?? 10_000;
  const maxUncompressedBytes = limits.maxUncompressedBytes ?? 4 * 1024 ** 3;
  const maxCompressionRatio = limits.maxCompressionRatio ?? 100;
  if (entries.length > maxEntries) throw new Error("archive_entry_limit");

  let total = 0;
  for (const entry of entries) {
    normalizeArchiveEntryName(entry.fileName);
    const uncompressed = Number(entry.uncompressedSize);
    const compressed = Number(entry.compressedSize);
    if (!Number.isSafeInteger(uncompressed) || uncompressed < 0 || !Number.isSafeInteger(compressed) || compressed < 0) {
      throw new Error("archive_size_invalid");
    }
    total += uncompressed;
    if (total > maxUncompressedBytes) throw new Error("archive_uncompressed_limit");
    if (uncompressed > 0 && compressed === 0) throw new Error("archive_compression_ratio");
    if (compressed > 0 && uncompressed / compressed > maxCompressionRatio) {
      throw new Error("archive_compression_ratio");
    }
  }
  return { entries: entries.length, uncompressedBytes: total };
}

export function sanitizeLogEvent(event) {
  const safe = {};
  for (const [key, value] of Object.entries(event ?? {})) {
    if (SAFE_LOG_KEYS.has(key)) safe[key] = value;
  }
  return safe;
}
