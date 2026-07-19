import assert from "node:assert/strict";
import test from "node:test";
import { LocalAIAdapter } from "../src/lib/ai-adapter.mjs";
import { json, startMockRuntime, streamFrames } from "./helpers/mock-runtime.mjs";

async function withRuntime(options, callback) {
  const runtime = await startMockRuntime(options);
  try {
    return await callback(runtime);
  } finally {
    await runtime.close();
  }
}

test("probe reports an unavailable runtime without remote fallback", async () => {
  const runtime = await startMockRuntime();
  const baseUrl = runtime.baseUrl;
  await runtime.close();
  const adapter = new LocalAIAdapter({ baseUrl, probeTimeoutMs: 100 });
  await assert.rejects(adapter.probe(), (error) => error.code === "unavailable");
});

test("probe rejects no-model and multi-model ambiguity", async () => {
  await withRuntime({ installedModels: [] }, async ({ baseUrl }) => {
    await assert.rejects(new LocalAIAdapter({ baseUrl }).probe(), (error) => error.code === "no_model");
  });
  await withRuntime({ installedModels: [{ name: "a" }, { name: "b" }] }, async ({ baseUrl }) => {
    await assert.rejects(new LocalAIAdapter({ baseUrl }).probe(), (error) => error.code === "ambiguous_model");
  });
});

test("one running model wins over multiple installed models", async () => {
  await withRuntime({ runningModels: [{ name: "active" }], installedModels: [{ name: "a" }, { name: "b" }] }, async ({ baseUrl }) => {
    const result = await new LocalAIAdapter({ baseUrl }).probe();
    assert.equal(result.model, "active");
  });
});

test("context overflow is rejected before any request and is never truncated", async () => {
  await withRuntime({}, async (runtime) => {
    const adapter = new LocalAIAdapter({ baseUrl: runtime.baseUrl, maxContextBytes: 32 });
    await adapter.probe();
    await assert.rejects(adapter.generate({ operation: "generate", selectedContext: [{ id: "1", text: "x".repeat(100) }] }), (error) => error.code === "context_overflow");
    assert.equal(runtime.state.generateCount, 0);
  });
});

test("only explicitly selected context enters the AI request", async () => {
  await withRuntime({}, async (runtime) => {
    const adapter = new LocalAIAdapter({ baseUrl: runtime.baseUrl });
    await adapter.probe();
    await adapter.generate({ operation: "rewrite", selectedContext: [{ id: "selected", text: "allowed" }], instruction: "rewrite" });
    const wire = JSON.parse(runtime.state.generateRequests[0].prompt);
    assert.deepEqual(wire.selected_context, [{ id: "selected", text: "allowed" }]);
    assert.doesNotMatch(runtime.state.generateRequests[0].prompt, /unselected|file_path|tools/i);
    assert.equal("tools" in runtime.state.generateRequests[0], false);
  });
});

test("empty output, malformed protocol, OOM, and redirects have stable errors", async () => {
  await withRuntime({ frames: [{ response: "", done: true }] }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl });
    await adapter.probe();
    await assert.rejects(adapter.generate({ operation: "generate" }), (error) => error.code === "empty");
  });
  await withRuntime({ generateHandler: (_request, response) => { response.writeHead(200); response.end("not-json\n"); } }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl });
    await adapter.probe();
    await assert.rejects(adapter.generate({ operation: "generate" }), (error) => error.code === "protocol_error");
  });
  await withRuntime({ generateHandler: (_request, response) => json(response, 500, { error: "out of memory" }) }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl });
    await adapter.probe();
    await assert.rejects(adapter.generate({ operation: "generate" }), (error) => error.code === "oom");
  });
  await withRuntime({ generateHandler: (_request, response) => { response.writeHead(302, { location: "http://example.com" }); response.end(); } }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl });
    await adapter.probe();
    await assert.rejects(adapter.generate({ operation: "generate" }), (error) => error.code === "protocol_error");
  });
});

test("first-chunk and no-progress timeout contracts are enforced", async () => {
  await withRuntime({ frames: [{ response: "late", done: true }], delaysMs: [80] }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl, firstChunkTimeoutMs: 30, totalTimeoutMs: 200 });
    await adapter.probe();
    await assert.rejects(adapter.generate({ operation: "generate" }), (error) => error.code === "timeout");
  });
  await withRuntime({ frames: [{ response: "first", done: false }, { response: "late", done: true }], delaysMs: [0, 80] }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl, firstChunkTimeoutMs: 30, idleTimeoutMs: 30, totalTimeoutMs: 200 });
    await adapter.probe();
    await assert.rejects(adapter.generate({ operation: "generate" }), (error) => error.code === "timeout");
  });
});

test("cancellation aborts the request and preserves caller ownership", async () => {
  await withRuntime({ frames: [{ response: "late", done: true }], delaysMs: [200] }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl, firstChunkTimeoutMs: 1_000 });
    await adapter.probe();
    const controller = new AbortController();
    const pending = adapter.generate({ operation: "generate", signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending, (error) => error.code === "cancelled");
  });
});

test("late results become preview-only instead of overwriting a newer revision", async () => {
  await withRuntime({ frames: [{ response: "late draft", done: true }], delaysMs: [20] }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl });
    await adapter.probe();
    let currentRevision = 8;
    const pending = adapter.generate({ operation: "rewrite", baseRevision: 8, getCurrentRevision: () => currentRevision });
    currentRevision = 9;
    const result = await pending;
    assert.equal(result.status, "preview_only");
    assert.equal(result.reason, "stale_revision");
  });
});

test("runtime restart is recoverable by retry and never falls back remotely", async () => {
  await withRuntime({
    generateHandler: async (_request, response, state) => {
      if (state.generateCount === 1) return response.destroy();
      return streamFrames(response, [{ response: "after restart", done: true }]);
    },
  }, async ({ baseUrl }) => {
    const adapter = new LocalAIAdapter({ baseUrl });
    await adapter.probe();
    await assert.rejects(adapter.generate({ operation: "generate" }), (error) => error.code === "unavailable" || error.code === "protocol_error");
    const result = await adapter.generate({ operation: "generate" });
    assert.equal(result.text, "after restart");
  });
});
