import { assertSafeLocalAiBaseUrl } from "./security.mjs";

export class AIContractError extends Error {
  constructor(code, message = code, options = {}) {
    super(message, options);
    this.name = "AIContractError";
    this.code = code;
  }
}

const OPERATIONS = new Set(["generate", "rewrite", "shorten", "expand", "tone"]);

export class LocalAIAdapter {
  constructor(options = {}) {
    this.baseUrl = assertSafeLocalAiBaseUrl(options.baseUrl ?? "http://127.0.0.1:11434");
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 1_000;
    this.firstChunkTimeoutMs = options.firstChunkTimeoutMs ?? 30_000;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 120_000;
    this.totalTimeoutMs = options.totalTimeoutMs ?? 300_000;
    this.maxContextBytes = options.maxContextBytes ?? 64 * 1024;
    this.model = options.model ?? null;
  }

  async probe() {
    try {
      const version = await this.#jsonRequest("/api/version", { timeoutMs: this.probeTimeoutMs });
      if (typeof version?.version !== "string" || version.version.length === 0) {
        throw new AIContractError("incompatible", "missing_runtime_version");
      }
      const [running, tags] = await Promise.all([
        this.#jsonRequest("/api/ps", { timeoutMs: this.probeTimeoutMs }),
        this.#jsonRequest("/api/tags", { timeoutMs: this.probeTimeoutMs }),
      ]);
      const runningModels = uniqueModelNames(running?.models);
      const installedModels = uniqueModelNames(tags?.models);
      let selected;
      if (runningModels.length === 1) selected = runningModels[0];
      else if (runningModels.length > 1) throw new AIContractError("ambiguous_model");
      else if (installedModels.length === 1) selected = installedModels[0];
      else if (installedModels.length === 0) throw new AIContractError("no_model");
      else throw new AIContractError("ambiguous_model");
      this.model = selected;
      return {
        available: true,
        runtime: "ollama",
        version: version.version,
        model: selected,
        capabilities: ["generate_text", "rewrite_text", "cancel"],
      };
    } catch (error) {
      throw normalizeAIError(error);
    }
  }

  async generate(request) {
    const operation = request?.operation;
    if (!OPERATIONS.has(operation)) throw new AIContractError("invalid_operation");
    if (!this.model) throw new AIContractError("unavailable", "probe_required");
    const selectedContext = Array.isArray(request.selectedContext) ? request.selectedContext : [];
    const promptPayload = {
      operation,
      selected_context: selectedContext.map((item) => ({
        id: String(item.id),
        text: String(item.text),
      })),
      instruction: String(request.instruction ?? ""),
    };
    const prompt = JSON.stringify(promptPayload);
    const inputBytes = Buffer.byteLength(prompt, "utf8");
    if (inputBytes > this.maxContextBytes) {
      throw new AIContractError("context_overflow", `context_bytes:${inputBytes}`);
    }

    const totalController = new AbortController();
    const totalTimer = setTimeout(() => totalController.abort(new Error("total_timeout")), this.totalTimeoutMs);
    const firstResponseController = new AbortController();
    const firstResponseTimer = setTimeout(() => firstResponseController.abort(new Error("first_response_timeout")), this.firstChunkTimeoutMs);
    const signals = [totalController.signal, firstResponseController.signal];
    if (request.signal) signals.push(request.signal);
    const signal = AbortSignal.any(signals);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/api/generate`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          prompt,
          stream: true,
          options: { temperature: 0 },
        }),
        signal,
      });
      clearTimeout(firstResponseTimer);
      assertNoRedirect(response);
      if (!response.ok) {
        const message = await response.text();
        if (/out of memory|oom|memory required/i.test(message)) throw new AIContractError("oom");
        throw new AIContractError("protocol_error", `http_${response.status}`);
      }
      if (!response.body) throw new AIContractError("protocol_error", "missing_body");
      const output = await readNdjsonResponse(response.body, {
        signal,
        firstChunkTimeoutMs: this.firstChunkTimeoutMs,
        idleTimeoutMs: this.idleTimeoutMs,
      });
      if (output.trim().length === 0) throw new AIContractError("empty");
      const currentRevision = request.getCurrentRevision?.();
      if (currentRevision != null && currentRevision !== request.baseRevision) {
        return { status: "preview_only", reason: "stale_revision", text: output, inputBytes };
      }
      return { status: "completed", text: output, inputBytes };
    } catch (error) {
      if (request.signal?.aborted) throw new AIContractError("cancelled");
      if (firstResponseController.signal.aborted) throw new AIContractError("timeout");
      if (totalController.signal.aborted) throw new AIContractError("timeout");
      throw normalizeAIError(error);
    } finally {
      clearTimeout(firstResponseTimer);
      clearTimeout(totalTimer);
    }
  }

  async #jsonRequest(route, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${route}`, {
        redirect: "manual",
        signal: controller.signal,
      });
      assertNoRedirect(response);
      if (!response.ok) throw new AIContractError("incompatible", `http_${response.status}`);
      try {
        return await response.json();
      } catch (error) {
        throw new AIContractError("protocol_error", "invalid_json", { cause: error });
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

function uniqueModelNames(models) {
  return [...new Set((Array.isArray(models) ? models : []).map((model) => model?.name ?? model?.model).filter(Boolean))];
}

function assertNoRedirect(response) {
  if (response.status >= 300 && response.status < 400) {
    throw new AIContractError("protocol_error", "redirect_denied");
  }
}

async function readNdjsonResponse(stream, options) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  let first = true;
  let doneFrame = false;
  try {
    while (true) {
      const timeoutMs = first ? options.firstChunkTimeoutMs : options.idleTimeoutMs;
      const result = await readWithTimeout(reader, timeoutMs, options.signal);
      if (result.done) break;
      first = false;
      buffer += decoder.decode(result.value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const frame = parseFrame(line);
        if (typeof frame.response === "string") output += frame.response;
        if (frame.done === true) doneFrame = true;
        if (typeof frame.error === "string") {
          if (/out of memory|oom|memory required/i.test(frame.error)) throw new AIContractError("oom");
          throw new AIContractError("protocol_error", "runtime_error_frame");
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const frame = parseFrame(buffer.trim());
      if (typeof frame.response === "string") output += frame.response;
      if (frame.done === true) doneFrame = true;
    }
    if (!doneFrame) throw new AIContractError("protocol_error", "missing_done_frame");
    return output;
  } finally {
    reader.releaseLock();
  }
}

async function readWithTimeout(reader, timeoutMs, signal) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AIContractError("timeout")), timeoutMs);
  });
  const aborted = new Promise((_, reject) => {
    if (signal.aborted) reject(new AIContractError("cancelled"));
    else signal.addEventListener("abort", () => reject(new AIContractError("cancelled")), { once: true });
  });
  try {
    return await Promise.race([reader.read(), timeout, aborted]);
  } finally {
    clearTimeout(timer);
  }
}

function parseFrame(line) {
  try {
    return JSON.parse(line);
  } catch (error) {
    throw new AIContractError("protocol_error", "invalid_ndjson", { cause: error });
  }
}

export function normalizeAIError(error) {
  if (error instanceof AIContractError) return error;
  if (error?.name === "AbortError" || error?.name === "TimeoutError") return new AIContractError("timeout");
  if (error instanceof TypeError && /fetch|network|connect|socket/i.test(error.message)) {
    return new AIContractError("unavailable");
  }
  return new AIContractError("protocol_error", error?.message ?? "unknown_error", { cause: error });
}
