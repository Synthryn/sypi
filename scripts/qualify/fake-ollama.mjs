// Fake local model server for the local-models scenario: answers like Ollama (/api/tags, /api/ps,
// /api/show, /api/pull, /api/delete) and, under /v1, like an OpenAI-compatible server. Pulls and
// deletes change what it lists. Every request (method, path, body) is appended to QUALIFY_LM_LOG.
// A long license comes first in /api/show for one model, so the host's size cap cuts that answer.
import http from "node:http";
import { appendFileSync } from "node:fs";

const LICENSE = "Community License Agreement. ".repeat(450);
const details = (family, size, quant) => ({
  parent_model: "",
  format: "gguf",
  family,
  families: [family],
  parameter_size: size,
  quantization_level: quant,
});
const installed = new Map([
  [
    "llama3.2:3b",
    {
      size: 2019393189,
      at: "2025-01-10T12:00:00-08:00",
      details: details("llama", "3.2B", "Q4_K_M"),
      ctx: 131072,
      long: true,
    },
  ],
  [
    "qwen2.5-coder:7b",
    {
      size: 4683087332,
      at: "2025-02-02T09:30:00-08:00",
      details: details("qwen2", "7.6B", "Q4_K_M"),
      ctx: 32768,
    },
  ],
]);
const loaded = new Set(["qwen2.5-coder:7b"]);
const log = (...parts) =>
  appendFileSync(
    process.env.QUALIFY_LM_LOG,
    `${new Date().toISOString().slice(11, 23)} ${parts.join(" ")}\n`,
  );
const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (part) => (raw += part));
    req.on("end", () => {
      const body = raw === "" ? {} : JSON.parse(raw);
      log(req.method, req.url, raw);
      const model = body.model ?? "";
      const entry = installed.get(model);
      if (req.method === "GET" && req.url === "/api/tags")
        return json(res, 200, {
          models: [...installed].map(([name, item]) => ({
            name,
            model: name,
            modified_at: item.at,
            size: item.size,
            digest: `sha256:${name.length.toString(16).padStart(64, "0")}`,
            details: item.details,
          })),
        });
      if (req.method === "GET" && req.url === "/api/ps")
        return json(res, 200, {
          models: [...loaded].map((name) => ({
            name,
            model: name,
            size: 6100000000,
            digest: "x",
            details: installed.get(name).details,
            expires_at: "2025-02-02T09:35:00-08:00",
            size_vram: 6100000000,
            context_length: 4096,
          })),
        });
      if (req.method === "GET" && req.url === "/v1/models")
        return json(res, 200, {
          object: "list",
          data: [
            { id: "gemma-2-9b-it", object: "model", created: 1735689600, owned_by: "llamacpp" },
          ],
        });
      if (req.method === "POST" && req.url === "/api/show")
        return entry
          ? json(res, 200, {
              license: entry.long ? LICENSE : "Apache 2.0",
              modelfile: entry.long ? `LICENSE """${LICENSE}"""` : "FROM x",
              parameters: "temperature 0.7",
              template: "{{ .Prompt }}",
              details: entry.details,
              model_info: { "general.architecture": "x", "x.context_length": entry.ctx },
              capabilities: ["completion", "tools"],
            })
          : json(res, 404, { error: `model '${model}' not found` });
      if (req.method === "POST" && req.url === "/api/pull")
        return void setTimeout(() => {
          installed.set(model, {
            size: 637000000,
            at: "2025-03-01T10:00:00-08:00",
            details: details("llama", "1B", "Q4_0"),
            ctx: 2048,
          });
          json(res, 200, { status: "success" });
        }, 1500);
      if (req.method === "DELETE" && req.url === "/api/delete") {
        loaded.delete(model);
        return installed.delete(model)
          ? json(res, 200)
          : json(res, 404, { error: `model '${model}' not found` });
      }
      return json(res, 404, { error: "not found" });
    });
  })
  .listen(Number(process.env.QUALIFY_LM_PORT), "127.0.0.1", () => console.error("fake ollama up"));
