import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { Diagrams, GUIDANCE, Refusal, type Request } from "../src/consumer.ts";
import { decode, pixel, scratch } from "./helpers.ts";

const scope = (configRevision = "rev") =>
  ({
    runtimeId: "r",
    historyId: "h",
    sessionId: "s",
    profileId: "p",
    runId: "run",
    operationId: "op",
    generation: "g",
    configRevision,
  }) as PluginHostScope;
const instance = { instanceId: "instance", profileId: "p" } as PluginHostInstance;

function make(settings: unknown = null, revision = "rev") {
  const calls: string[] = [];
  const request = (async (method: string) => {
    calls.push(method);
    if (method === "host.configuration.read")
      return { configRevision: revision, configuration: settings };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  return { app: new Diagrams(instance, request, scratch("app"), undefined), calls };
}
const signal = new AbortController().signal;
type Out = Record<string, unknown>;

describe("diagram.render", () => {
  it("returns the picture's file with its size, engine and a summary, and the file is a PNG in the theme", async () => {
    const { app } = make({ theme: "paper" });
    const out = (await app.invoke("o", scope(), { source: "graph LR\n A --> B" }, signal)) as Out;
    expect(out).toMatchObject({
      type: "diagram",
      ok: true,
      kind: "mermaid",
      engine: "builtin",
      diagram: "flowchart",
      cached: false,
    });
    const [path] = out["paths"] as string[];
    expect(existsSync(path as string)).toBe(true);
    const image = decode(readFileSync(path as string));
    expect([image.width, image.height]).toEqual([out["width"], out["height"]]);
    expect(pixel(image, 0, 0)).toEqual([0xf5, 0xf2, 0xec, 255]);
    expect(out["summary"]).toMatch(
      /Drew a flowchart diagram with the built-in renderer: \d+x\d+ px\./u,
    );
    const again = (await app.invoke("o", scope(), { source: "graph LR\n A --> B" }, signal)) as Out;
    expect(again).toMatchObject({ cached: true, paths: [path] });
    expect(again["summary"]).toMatch(/from the cache/u);
  });

  it("gives source it cannot draw back as a result the model can read, not as a failed call", async () => {
    const { app } = make();
    const out = (await app.invoke(
      "o",
      scope(),
      { source: "graph TD\n A --> B\n B[oops" },
      signal,
    )) as Out;
    expect(out).toMatchObject({ ok: false, paths: [], engine: "", width: 0 });
    expect(out["summary"]).toMatch(/line 3/u);
  });

  it("refuses input outside its schema before reading any setting", async () => {
    const { app, calls } = make();
    for (const bad of [
      null,
      [],
      {},
      { source: "" },
      { source: 3 },
      { source: "a", kind: "svg" },
      { source: "a", extra: 1 },
      { source: "x".repeat(40001) },
    ])
      await expect(app.invoke("o", scope(), bad as never, signal)).rejects.toThrow(Refusal);
    expect(calls).toEqual([]);
  });

  it("refuses when the settings belong to another revision or are invalid", async () => {
    await expect(
      make(null, "other").app.invoke("o", scope(), { source: "graph TD\n A-->B" }, signal),
    ).rejects.toThrow(/revision mismatch/u);
    await expect(
      make({ scale: 99 }).app.invoke("o", scope(), { source: "graph TD\n A-->B" }, signal),
    ).rejects.toThrow(/Cannot read the diagrams settings.*scale/u);
  });

  it("reads the settings once per revision", async () => {
    const { app, calls } = make();
    await app.invoke("o", scope(), { source: "graph TD\n A-->B" }, signal);
    await app.invoke("o", scope(), { source: "graph TD\n A-->C" }, signal);
    expect(calls.filter((call) => call === "host.configuration.read")).toHaveLength(1);
  });
});

describe("guidance hook", () => {
  const input = (instructions: string[]): PluginTransformInput =>
    ({
      phase: "model.before_request",
      scope: scope(),
      run: {},
      requestId: "q",
      instructions,
    }) as unknown as PluginTransformInput;

  it("adds one instruction to the request, once", async () => {
    const { app } = make();
    const first = await app.hook("o", input(["be brief"]));
    expect(first).toEqual({ status: "replaced", value: { instructions: ["be brief", GUIDANCE] } });
    expect(await app.hook("o", input(["be brief", GUIDANCE]))).toEqual({ status: "unchanged" });
    expect(GUIDANCE).toMatch(/diagram\.render/u);
  });

  it("leaves the request alone when the guidance setting is off", async () => {
    expect(await make({ guidance: false }).app.hook("o", input([]))).toEqual({
      status: "unchanged",
    });
  });

  it("ignores the other phases", async () => {
    const other = {
      phase: "message.before_request",
      scope: scope(),
      run: {},
      messages: [],
    } as unknown as PluginTransformInput;
    expect(await make().app.hook("o", other)).toEqual({ status: "unchanged" });
  });
});
