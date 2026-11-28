import { afterEach, expect, it } from "vitest";
import { app, cleanup, localServer, settings } from "./helpers.ts";

afterEach(cleanup);

it("lists the installed models with size, family, quantization, context and what is loaded", async () => {
  const server = await localServer();
  const result = await app(settings(server.url)).call("localmodels.list");
  expect(result.status).toBe("ok");
  expect(result.columns).toEqual([
    "model",
    "size",
    "family",
    "params",
    "quant",
    "context",
    "running",
  ]);
  expect(result.rows).toEqual([
    ["llama3.2:3b", "2.0 GB", "llama", "3.2B", "Q4_K_M", "", ""],
    ["nomic-embed-text:latest", "274 MB", "nomic-bert", "137M", "F16", "2K", ""],
    ["qwen2.5-coder:7b", "4.7 GB", "qwen2", "7.6B", "Q4_K_M", "32K", "6.1 GB · ctx 4K"],
  ]);
  expect(result.summary).toBe("3 installed models (7.0 GB); loaded: qwen2.5-coder:7b (6.1 GB)");
});

it("asks a model's context length once and remembers it", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.call("localmodels.list");
  await host.call("localmodels.list");
  expect(server.seen.filter((entry) => entry.url === "/api/show")).toHaveLength(3);
});

it("probeLimit and probeContext decide how many models are asked about", async () => {
  const server = await localServer();
  const two = await app(settings(server.url, { probeLimit: 2 })).call("localmodels.list");
  expect(server.seen.filter((entry) => entry.url === "/api/show")).toHaveLength(2);
  expect(two.rows.map((row) => row[5])).toEqual(["", "", "32K"]);
  const quiet = await localServer();
  await app(settings(quiet.url, { probeContext: false })).call("localmodels.list");
  expect(quiet.seen.filter((entry) => entry.url === "/api/show")).toHaveLength(0);
});

it("sortBy and sizeUnits change the order and the words", async () => {
  const server = await localServer();
  const host = app(
    settings(server.url, { sortBy: "size", sizeUnits: "binary", probeContext: false }),
  );
  const result = await host.call("localmodels.list");
  expect(result.rows.map((row) => [row[0], row[1]])).toEqual([
    ["qwen2.5-coder:7b", "4.4 GiB"],
    ["llama3.2:3b", "1.9 GiB"],
    ["nomic-embed-text:latest", "262 MiB"],
  ]);
  host.setConfig(settings(server.url, { sortBy: "modified", probeContext: false }));
  expect((await host.call("localmodels.list")).rows.map((row) => row[0])).toEqual([
    "qwen2.5-coder:7b",
    "llama3.2:3b",
    "nomic-embed-text:latest",
  ]);
});

it("tableRows limits the rows and says so", async () => {
  const server = await localServer();
  const result = await app(settings(server.url, { tableRows: 2, probeContext: false })).call(
    "localmodels.list",
  );
  expect(result).toMatchObject({ truncated: true, count: 3 });
  expect(result.rows).toHaveLength(2);
});

it("shows what is loaded with its memory, GPU share and the context it runs with", async () => {
  const server = await localServer();
  const result = await app(settings(server.url)).call("localmodels.list", { running: true });
  expect(result.rows).toEqual([
    ["qwen2.5-coder:7b", "6.1 GB", "100%", "4K", "2025-02-02 09:35:00"],
  ]);
  const idle = await localServer({ loaded: false });
  expect((await app(settings(idle.url)).call("localmodels.list", { running: true })).summary).toBe(
    "No model is loaded.",
  );
});

it("details of one model: a short name finds :latest, and an answer cut at the cap says so", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  const small = await host.call("localmodels.list", { model: "nomic-embed-text" });
  expect(small.text).toContain("Context length: 2K tokens");
  expect(small.text).toContain("Capabilities: embedding");
  const long = await host.call("localmodels.list", { model: "llama3.2:3b" });
  expect(long.text).toContain("cut at the host's size cap");
  expect((await host.call("localmodels.list", { model: "mistral" })).summary).toContain(
    "mistral is not installed. Installed: llama3.2:3b",
  );
});

it("lists an OpenAI-compatible server beside Ollama and survives one of them being down", async () => {
  const server = await localServer();
  const config = settings(server.url, { openaiUrl: `${server.url}v1/` });
  const only = await app(config).call("localmodels.list", { server: "openai" });
  expect(only.rows).toEqual([
    ["gemma-2-9b-it-Q4_K_M.gguf", "5.8 GB", "llamacpp", "9.2B", "", "8K", ""],
  ]);
  const both = await app(config).call("localmodels.list");
  expect(both.columns.at(-1)).toBe("server");
  expect(both.rows.map((row) => row.at(-1))).toContain("OpenAI-compatible");
  const away = await app(
    settings("http://127.0.0.1:9/", {
      openaiUrl: `${server.url}v1/`,
      destinations: [
        ...settings(server.url).destinations,
        ...settings("http://127.0.0.1:9/").destinations,
      ],
    }),
  ).call("localmodels.list");
  expect(away.count).toBe(1);
  expect(away.notes[0]).toContain("Ollama");
});

it("a missing connection is refused with the way to connect it, and nothing is sent", async () => {
  const host = app(null);
  const result = await host.call("localmodels.list");
  expect(result.status).toBe("refused");
  expect(result.summary).toContain("Connect an HTTP API");
  expect(host.networkCalls()).toHaveLength(0);
});

it("pull runs one request, shows a job with its output and ends it; the model is then installed", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  const result = await host.call("localmodels.pull", { model: "phi4:14b" });
  expect(result).toMatchObject({ status: "ok", summary: "phi4:14b: Pulled phi4:14b." });
  expect(server.installed.has("phi4:14b")).toBe(true);
  expect(server.seen.find((entry) => entry.url === "/api/pull")?.body).toEqual({
    model: "phi4:14b",
    stream: false,
  });
  expect(host.effects.find((effect) => effect.kind === "job.register")).toMatchObject({
    title: "Pull phi4:14b",
    stoppable: false,
  });
  expect(host.reports.at(-1)).toMatchObject({ status: "exited", exitCode: 0 });
  expect(host.reports.some((report) => report.append?.includes("Pulling phi4:14b"))).toBe(true);
});

it("hostJobs off keeps a pull out of the Jobs tray", async () => {
  const server = await localServer();
  const host = app(settings(server.url, { hostJobs: false }));
  await host.call("localmodels.pull", { model: "phi4:14b" });
  expect(host.effects.some((effect) => effect.kind === "job.register")).toBe(false);
  expect(host.reports).toEqual([]);
});

it("a pull the server refuses reports its words and ends the job as failed", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  const result = await host.call("localmodels.pull", { model: "missing:1b" });
  expect(result).toMatchObject({ status: "failed" });
  expect(result.summary).toContain("pull model manifest: file does not exist");
  expect(host.reports.at(-1)).toMatchObject({ status: "failed", exitCode: 1 });
});

it("a pull that outlasts the call's time says so and ends the job as timed out", async () => {
  const server = await localServer({ stallPulls: 99 });
  const host = app(settings(server.url, { progressSeconds: 1 }), { capMs: 1500 });
  const result = await host.call("localmodels.pull", { model: "phi4:14b" }, 6000);
  expect(result.status).toBe("partial");
  expect(result.summary).toContain("run the pull again");
  expect(host.reports.at(-1)).toMatchObject({ status: "timed_out" });
  expect(host.reports.some((report) => report.append?.includes("still pulling"))).toBe(true);
  // The call's time (6 s minus the margin) is spent in requests that the host ends at its cap.
  expect(host.remaining.filter((ms) => ms === 1500).length).toBeGreaterThan(1);
});

it("a request the host ended at its cap is followed by another that continues the download", async () => {
  const server = await localServer({ stallPulls: 1 });
  const host = app(settings(server.url), { capMs: 1500 });
  const result = await host.call("localmodels.pull", { model: "phi4:14b" }, 10_000);
  expect(result.status).toBe("ok");
  expect(server.seen.filter((entry) => entry.url === "/api/pull")).toHaveLength(2);
  expect(server.installed.has("phi4:14b")).toBe(true);
});

it("a pull that cannot reach the server fails at once instead of retrying", async () => {
  const host = app(settings("http://127.0.0.1:9/"), { capMs: 1500 });
  const result = await host.call("localmodels.pull", { model: "phi4:14b" }, 10_000);
  expect(result.status).toBe("failed");
  expect(host.networkCalls()).toHaveLength(1);
});

it("pullTimeoutSeconds caps how long one pull waits", async () => {
  const server = await localServer();
  const host = app(settings(server.url, { pullTimeoutSeconds: 10 }));
  await host.call("localmodels.pull", { model: "phi4:14b" }, 600_000);
  expect(host.remaining.find((ms) => ms === 10_000)).toBe(10_000);
});

it("remove deletes the model; an unknown one is refused in the server's terms", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  expect(await host.call("localmodels.remove", { model: "llama3.2:3b" })).toMatchObject({
    status: "ok",
    summary: "Removed llama3.2:3b.",
  });
  expect(server.installed.has("llama3.2:3b")).toBe(false);
  expect(server.seen.find((entry) => entry.method === "DELETE")?.body).toEqual({
    model: "llama3.2:3b",
  });
  expect((await host.call("localmodels.remove", { model: "llama3.2:3b" })).summary).toBe(
    "llama3.2:3b is not installed.",
  );
});

it("refuses a model name that is not one and unknown inputs before sending anything", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  expect((await host.call("localmodels.pull", { model: "../etc" })).summary).toContain(
    "Give a model name",
  );
  expect((await host.call("localmodels.list", { limt: 3 })).summary).toContain(
    "Unknown input limt",
  );
  expect((await host.call("localmodels.list", { limit: 0 })).summary).toContain("from 1 to 64");
  expect(host.networkCalls()).toHaveLength(0);
});
