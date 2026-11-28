import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { isPublicClientNode } from "sypi/sdk/protocol";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Models } from "../src/api.ts";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { Jobs, type JobReport } from "../src/jobs.ts";
import type { Node } from "../src/nodes.ts";
import { Publisher, STATUS_VIEW } from "../src/publish.ts";
import type { Result } from "../src/tools.ts";

const closers: (() => Promise<void>)[] = [];
export async function cleanup() {
  await Promise.all(closers.splice(0).map((close) => close()));
}

const OLLAMA_TAGS = {
  models: [
    {
      name: "llama3.2:3b",
      model: "llama3.2:3b",
      modified_at: "2025-01-10T12:00:00.123456789-08:00",
      size: 2019393189,
      digest: "a80c4f17acd55265feec403c7aef86be0c25983ab279d83f3bcd3abbcb5b8b72",
      details: {
        parent_model: "",
        format: "gguf",
        family: "llama",
        families: ["llama"],
        parameter_size: "3.2B",
        quantization_level: "Q4_K_M",
      },
    },
    {
      name: "qwen2.5-coder:7b",
      model: "qwen2.5-coder:7b",
      modified_at: "2025-02-02T09:30:00.5-08:00",
      size: 4683087332,
      digest: "dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364",
      details: {
        parent_model: "",
        format: "gguf",
        family: "qwen2",
        families: ["qwen2"],
        parameter_size: "7.6B",
        quantization_level: "Q4_K_M",
      },
    },
    {
      name: "nomic-embed-text:latest",
      model: "nomic-embed-text:latest",
      modified_at: "2024-12-01T08:00:00-08:00",
      size: 274302450,
      digest: "0a109f422b47e3a30ba2b10eca18548e944e8a23073ee3f3e947efcf3c45e59f",
      details: {
        parent_model: "",
        format: "gguf",
        family: "nomic-bert",
        families: ["nomic-bert"],
        parameter_size: "137M",
        quantization_level: "F16",
      },
    },
  ],
};
const OLLAMA_PS = {
  models: [
    {
      name: "qwen2.5-coder:7b",
      model: "qwen2.5-coder:7b",
      size: 6100000000,
      digest: "dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364",
      details: {
        format: "gguf",
        family: "qwen2",
        parameter_size: "7.6B",
        quantization_level: "Q4_K_M",
      },
      expires_at: "2025-02-02T09:35:00.25-08:00",
      size_vram: 6100000000,
      context_length: 4096,
    },
  ],
};
/** A license long enough that the answer passes the host's 16 KiB cap before the details come. */
const LONG_LICENSE = "Meta Llama 3.2 Community License Agreement. ".repeat(400);
const SHOW = {
  "llama3.2:3b": {
    license: LONG_LICENSE,
    modelfile: `# Modelfile\nFROM x\nLICENSE """${LONG_LICENSE}"""`,
    parameters: 'stop "<|eot_id|>"',
    template: "{{ .Prompt }}",
    details: {
      format: "gguf",
      family: "llama",
      parameter_size: "3.2B",
      quantization_level: "Q4_K_M",
    },
    model_info: { "general.architecture": "llama", "llama.context_length": 131072 },
    capabilities: ["completion", "tools"],
  },
  "qwen2.5-coder:7b": {
    license: "Apache 2.0",
    modelfile: "FROM qwen",
    parameters: "temperature 0.7\nstop <|im_end|>",
    template: "<|im_start|>{{ .Prompt }}",
    details: {
      format: "gguf",
      family: "qwen2",
      parameter_size: "7.6B",
      quantization_level: "Q4_K_M",
    },
    model_info: { "general.architecture": "qwen2", "qwen2.context_length": 32768 },
    capabilities: ["completion", "tools", "insert"],
  },
  "nomic-embed-text:latest": {
    license: "Apache 2.0",
    modelfile: "FROM nomic",
    parameters: "",
    template: "{{ .Prompt }}",
    details: {
      format: "gguf",
      family: "nomic-bert",
      parameter_size: "137M",
      quantization_level: "F16",
    },
    model_info: { "general.architecture": "nomic-bert", "nomic-bert.context_length": 2048 },
    capabilities: ["embedding"],
  },
} as const;
const OPENAI = {
  object: "list",
  data: [
    {
      id: "gemma-2-9b-it-Q4_K_M.gguf",
      object: "model",
      created: 1735689600,
      owned_by: "llamacpp",
      meta: {
        vocab_type: 1,
        n_vocab: 256000,
        n_ctx_train: 8192,
        n_embd: 3584,
        n_params: 9241705984,
        size: 5760000000,
      },
    },
  ],
};

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: Record<string, unknown>;
}
interface ServerOptions {
  /** Milliseconds a pull takes. */
  readonly pullMs?: number;
  /** Pull requests that are never answered (the host ends them at its deadline). */
  readonly stallPulls?: number;
  readonly loaded?: boolean;
}

const json = (res: ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

/** A server that answers like Ollama and, under /v1, like an OpenAI-compatible one. */
export async function localServer(options: ServerOptions = {}) {
  const seen: Seen[] = [];
  let stalled = 0;
  const installed = new Set(OLLAMA_TAGS.models.map((model) => model.name));
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      const body = raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>);
      seen.push({ method: req.method ?? "", url: req.url ?? "", body });
      const model = typeof body["model"] === "string" ? body["model"] : "";
      if (req.method === "GET" && req.url === "/api/tags")
        return json(res, 200, {
          models: OLLAMA_TAGS.models.filter((item) => installed.has(item.name)),
        });
      if (req.method === "GET" && req.url === "/api/ps")
        return json(res, 200, options.loaded === false ? { models: [] } : OLLAMA_PS);
      if (req.method === "GET" && req.url === "/v1/models") return json(res, 200, OPENAI);
      if (req.method === "POST" && req.url === "/api/show") {
        const shown = SHOW[model as keyof typeof SHOW];
        return shown && installed.has(model)
          ? json(res, 200, shown)
          : json(res, 404, { error: `model '${model}' not found` });
      }
      if (req.method === "POST" && req.url === "/api/pull") {
        if (model.startsWith("missing"))
          return json(res, 500, { error: "pull model manifest: file does not exist" });
        if (stalled++ < (options.stallPulls ?? 0)) return;
        return void setTimeout(() => {
          installed.add(model);
          json(res, 200, { status: "success" });
        }, options.pullMs ?? 0);
      }
      if (req.method === "DELETE" && req.url === "/api/delete") {
        if (!installed.delete(model))
          return json(res, 404, { error: `model '${model}' not found` });
        return void res.writeHead(200).end();
      }
      return json(res, 404, { error: "not found" });
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return { url: `http://127.0.0.1:${address.port}/`, seen, installed };
}

/** What the host does for a network effect: really sends it, caps the body, and ends a request at its deadline. */
function network(effect: Record<string, unknown>, remainingMs: number): Promise<unknown> {
  const cap = effect["method"] === "GET" ? 48 * 1024 : 16 * 1024;
  return new Promise((resolve) => {
    const req = httpRequest(
      new URL(effect["url"] as string),
      {
        method: effect["method"] as string,
        headers: {
          ...(effect["headers"] as Record<string, string>),
          "content-length": String(Buffer.byteLength(effect["body"] as string)),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const all = Buffer.concat(chunks);
          resolve({
            status: "completed",
            value: {
              statusCode: res.statusCode,
              body: all.subarray(0, cap).toString("utf8"),
              truncated: all.length > cap,
            },
          });
        });
      },
    );
    req.setTimeout(remainingMs, () => {
      req.destroy();
      resolve({ status: "failed", effects: "unknown", reason: "deadline" });
    });
    req.on("error", () =>
      resolve({ status: "failed", effects: "none", reason: "connection refused" }),
    );
    req.end(effect["body"] as string);
  });
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "local-models" },
} as unknown as PluginHostInstance;

/** The settings that cover a server at `url` with every method. */
export const settings = (url: string, extra: Record<string, unknown> = {}) => ({
  destinations: ["GET", "POST", "DELETE"].map((method) => ({
    destinationId: `lm-${method.toLowerCase()}`,
    destinationRevision: "rev",
    method,
    url,
  })),
  ollamaUrl: url,
  ...extra,
});

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** A consumer over a fake host: settings come from `config`; network effects really go out. */
export function app(config: unknown = null, options: { drawn?: boolean; capMs?: number } = {}) {
  let current = config;
  let revision = 0;
  const panels: { children: Node[]; fallback: string }[] = [];
  const statuses: string[] = [];
  const reports: JobReport[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  const remaining: number[] = [];
  let admitted: Record<string, unknown> = {};
  let admittedMs = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: current };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as {
        kind: string;
        delivery?: {
          view: {
            scope: { viewId: string };
            root: Node & { children: Node[]; text?: string };
            fallback: { text: string };
          };
        };
      };
      effects.push(effect);
      admitted = effect;
      admittedMs = Math.min(params["remainingMs"] as number, options.capMs ?? 120_000);
      remaining.push(admittedMs);
      const view = effect.delivery?.view;
      if (view && !isPublicClientNode(view.root))
        throw new Error(
          `The host would refuse this tree: ${JSON.stringify(view.root).slice(0, 400)}`,
        );
      if (view?.scope.viewId === STATUS_VIEW) statuses.push(String(view.root.text));
      else if (view) panels.push({ children: view.root.children, fallback: view.fallback.text });
      return { actionId: "a", actionRevision: "r", remainingMs: admittedMs };
    }
    if (method === "host.effect.execute")
      return admitted["kind"] === "network.request"
        ? network(admitted, admittedMs)
        : { status: "completed", value: { revision: `v${effects.length}` } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const consumer = new Consumer(
    new Models(host, options.capMs),
    new Publisher(
      host,
      { registrationId: "panel", revision: "v1" },
      { registrationId: "status", revision: "v1" },
      options.drawn === false
        ? { badges: false, table: false, code: false }
        : { badges: true, table: true, code: false },
    ),
    new Jobs(host, (report) => reports.push(report)),
  );
  const scope = (run = "run") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const latest = () => panels.at(-1)?.children ?? [];
  return {
    effects,
    panels,
    statuses,
    reports,
    remaining,
    networkCalls: () => effects.filter((effect) => effect.kind === "network.request"),
    delegated: () => effects.filter((effect) => effect.kind === "child.delegate"),
    call: (tool: string, input: unknown = {}, ms = 60_000) =>
      consumer.invoke("occ", scope(), tool, input as never, ms) as unknown as Promise<Result>,
    command: (text = "") => consumer.command("occ", scope("panel"), text),
    hook: () => consumer.hook("occ", scope("hook")),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    nodes: () => flat(latest()),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.label] : [])),
    buttonIds: () =>
      flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    tableRows: () => flat(latest()).flatMap((node) => (node.kind === "table" ? node.rows : [])),
    badges: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "badges" ? node.items.map((item) => item.label) : [],
      ),
    selected: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "choice" && node.nodeId === "model" ? [node.selectedId] : [],
      )[0],
    setConfig: (next: unknown) => {
      current = next;
      revision++;
    },
  };
}
