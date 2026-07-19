import http from "node:http";

export async function startMockRuntime(options = {}) {
  const state = {
    generateRequests: [],
    generateCount: 0,
    probeCount: 0,
  };
  const server = http.createServer(async (request, response) => {
    if (request.url === "/api/version") {
      state.probeCount += 1;
      if (options.versionHandler) return options.versionHandler(request, response, state);
      return json(response, 200, options.version ?? { version: "0.31.2" });
    }
    if (request.url === "/api/ps") return json(response, 200, { models: options.runningModels ?? [] });
    if (request.url === "/api/tags") return json(response, 200, { models: options.installedModels ?? [{ name: "fixture:latest" }] });
    if (request.url === "/api/generate") {
      state.generateCount += 1;
      const body = await readBody(request);
      state.generateRequests.push(JSON.parse(body));
      if (options.generateHandler) return options.generateHandler(request, response, state);
      return streamFrames(response, options.frames ?? [
        { response: "fixture output", done: false },
        { response: "", done: true },
      ], options.delaysMs ?? []);
    }
    return json(response, 404, { error: "not_found" });
  });
  await new Promise((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function json(response, status, body, headers = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

export async function streamFrames(response, frames, delaysMs = []) {
  response.writeHead(200, { "content-type": "application/x-ndjson" });
  for (let index = 0; index < frames.length; index += 1) {
    const delay = delaysMs[index] ?? 0;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    response.write(`${JSON.stringify(frames[index])}\n`);
  }
  response.end();
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}
