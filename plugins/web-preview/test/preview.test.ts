import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { Node } from "../src/panel.ts";
import { app, cleanup, flat, jobIdOf, labels, scope, signal, texts, type Box } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

const tool = (box: Box, input: Record<string, unknown> = {}) =>
  box.preview.invoke("occurrence", scope, input as never, 60000, signal()) as Promise<{
    status: string;
    text: string;
    url: string;
    width: number;
    height: number;
    paths: string[];
    server: string;
  }>;
const command = (box: Box, text = "") =>
  box.preview.command("occurrence", scope, text, 60000, signal());
const press = (box: Box, nodeId: string) =>
  box.preview.action(
    {
      occurrenceId: "occurrence",
      scope,
      nodeId,
      value: { kind: "press" },
      remainingMs: 60000,
    } as never,
    signal(),
  );
const typed = (box: Box, nodeId: string, text: string) =>
  box.preview.action(
    {
      occurrenceId: "occurrence",
      scope,
      nodeId,
      value: { kind: "input", text },
      remainingMs: 60000,
    } as never,
    signal(),
  );
const panel = (box: Box) => box.panels.at(-1)?.children ?? [];
const windowSize = (box: Box) =>
  box
    .engineCalls()
    .at(-1)
    ?.find((arg) => arg.startsWith("--window-size="));
const target = (box: Box) => box.engineCalls().at(-1)?.at(-1);
const group = (nodes: readonly Node[], label: string) =>
  flat(nodes).find((node) => node.kind === "group" && node.label === label);

describe("preview.screenshot", () => {
  it("refuses while the server is not running unless the tool may start it", async () => {
    const box = await app();
    const result = await tool(box);
    expect(result.status).toBe("refused");
    expect(result.text).toContain("toolStartsServer");
    expect(box.engineCalls()).toEqual([]);
  });

  it("starts the server when allowed, takes a picture at the default viewport and keeps the server", async () => {
    const box = await app({ toolStartsServer: true });
    const result = await tool(box);
    expect(result).toMatchObject({ status: "captured", width: 1280, height: 800, server: "ready" });
    expect(windowSize(box)).toBe("--window-size=1280,800");
    expect(existsSync(result.paths[0] ?? "")).toBe(true);
    expect(result.paths[0]).toContain(`${box.data}/shots/`);
    expect(result.text).toContain("You cannot view it");
    expect(box.preview.server.phase).toBe("ready");
    expect(box.effects[0]).toMatchObject({ kind: "job.register", stoppable: true });
  });

  it("takes the height from a configured viewport of that width, else from defaultHeight", async () => {
    const box = await app({ toolStartsServer: true, defaultHeight: 600 });
    expect(await tool(box, { width: 390 })).toMatchObject({ width: 390, height: 844 });
    expect(windowSize(box)).toBe("--window-size=390,844");
    expect(await tool(box, { width: 500 })).toMatchObject({ width: 500, height: 600 });
    expect(windowSize(box)).toBe("--window-size=500,600");
  });

  it("follows the viewport settings", async () => {
    const box = await app({
      toolStartsServer: true,
      viewports: [{ name: "wide", width: 1920, height: 1080 }],
      defaultViewport: "wide",
    });
    expect(await tool(box)).toMatchObject({ width: 1920, height: 1080 });
  });

  it("opens the requested page of the server and refuses other addresses", async () => {
    const box = await app({ toolStartsServer: true });
    const result = await tool(box, { path: "/about?tab=2" });
    expect(target(box)).toBe(`${result.url.replace(/\/about.*/u, "")}/about?tab=2`);
    for (const path of ["//evil.example", "/../etc", "http://evil.example/"]) {
      const refused = await tool(box, { path });
      expect(refused.status).toBe("refused");
    }
    expect((await tool(box, { width: 100 })).status).toBe("refused");
    expect((await tool(box, { other: 1 })).status).toBe("refused");
  });

  it("reports a browser that failed, with its own words", async () => {
    const box = await app({ toolStartsServer: true });
    await tool(box);
    box.breakEngine();
    const result = await tool(box);
    expect(result.status).toBe("refused");
    expect(result.text).toContain("ended with code 3");
    expect(result.text).toContain("no display");
  });

  it.each([
    [{ enabled: false }, "turned off"],
    [{ modelTool: false }, "modelTool"],
    [{ capture: "off" }, "turned off"],
  ])("is refused by the settings %j", async (settings, why) => {
    const box = await app({ toolStartsServer: true, ...settings });
    const result = await tool(box);
    expect(result.status).toBe("refused");
    expect(result.text).toContain(why);
    expect(box.engineCalls()).toEqual([]);
  });

  it("tells the agent which browser tools to call when there is no local browser", async () => {
    const box = await app(
      { toolStartsServer: true, engine: "/nonexistent/browser" },
      { installed: ["browser.open", "browser.screenshot"] },
    );
    const result = await tool(box, { path: "/docs" });
    expect(result.status).toBe("handoff");
    expect(result.text).toContain("browser.open");
    expect(result.text).toContain(result.url);
    expect(result.paths).toEqual([]);
    const renamed = await app(
      {
        toolStartsServer: true,
        engine: "/nonexistent/browser",
        browserOpenTool: "web.open",
        browserShotTool: "web.shot",
      },
      { installed: ["web.open", "web.shot"] },
    );
    expect((await tool(renamed)).text).toContain("web.shot");
  });

  it("explains when neither a browser nor the browser package exists", async () => {
    const box = await app(
      { toolStartsServer: true, engine: "/nonexistent/browser" },
      { installed: ["browser.open"] },
    );
    const result = await tool(box);
    expect(result.status).toBe("refused");
    expect(result.text).toContain("No browser to take pictures with");
    expect(result.text).toContain("Install Google Chrome");
  });
});

describe("/preview", () => {
  it("starts the server, shows its address and a button for every viewport", async () => {
    const box = await app();
    await command(box);
    expect(box.preview.server.phase).toBe("ready");
    const status = panel(box).find((node) => node.kind === "badges");
    expect(status).toMatchObject({
      items: [{ label: "Running", tone: "success" }, { label: box.preview.server.url }],
    });
    expect(labels(panel(box))).toEqual(
      expect.arrayContaining([
        "Stop server",
        "Restart",
        "mobile 390x844",
        "tablet 768x1024",
        "desktop 1280x800",
        "All sizes",
      ]),
    );
    expect(box.panels.at(-1)?.fallback).toBe(`Dev server running at ${box.preview.server.url}`);
    expect(texts(panel(box)).join("\n")).toContain("Pictures are taken with configured browser");
    expect(box.jobs.map((job) => job.status).filter(Boolean)).toEqual([]);
  });

  it("shows the recent log and the error lines, as many as the settings say", async () => {
    const box = await app({ logLines: 1, errorLines: 1 });
    await command(box);
    await eventually(() => expect(box.preview.server.errors).not.toEqual([]));
    await command(box);
    const log = flat(panel(box)).find((node) => node.nodeId === "log-text");
    expect(log).toMatchObject({ kind: "code" });
    expect((log as { text: string }).text.split("\n")).toHaveLength(1);
    const wide = await app({ logLines: 10 });
    await command(wide);
    // The panel is drawn when the port answers, which can be before stderr was read: draw it again.
    await eventually(() => expect(wide.preview.server.errors).not.toEqual([]));
    await command(wide);
    const all = flat(panel(wide)).find((node) => node.nodeId === "log-text") as { text: string };
    expect(all.text).toContain("starting dev server");
    expect(
      (flat(panel(wide)).find((node) => node.nodeId === "errors-text") as { text: string }).text,
    ).toContain("an Error went to stderr");
  });

  it("explains a server that cannot start, in the panel", async () => {
    const box = await app({ command: "no-such-program-xyz" });
    await command(box);
    expect(texts(panel(box)).join("\n")).toContain("no-such-program-xyz is not installed");
    expect(labels(panel(box))).toContain("Start server");
    const crashed = await app({ command: `${process.execPath} server.mjs crash --port 1` });
    await command(crashed);
    expect(texts(crashed.panels.at(-1)?.children ?? []).join("\n")).toContain(
      "Cannot find module 'vite'",
    );
  });

  it("takes a picture of one viewport and offers to attach it", async () => {
    const box = await app();
    await command(box);
    await command(box, "shot mobile /pricing");
    expect(windowSize(box)).toBe("--window-size=390,844");
    expect(target(box)).toBe(`${box.preview.server.url}/pricing`);
    const shot = group(panel(box), "mobile") as Extract<Node, { kind: "group" }>;
    const path = box
      .engineCalls()
      .at(-1)
      ?.find((arg) => arg.startsWith("--screenshot="))
      ?.slice(13);
    expect(shot.children.map((node) => node.kind)).toEqual([
      "text",
      "image",
      "button",
      "button",
      "button",
    ]);
    expect(shot.children).toContainEqual({
      kind: "button",
      nodeId: `client:attach:${path}`,
      label: "Attach to message",
    });
    expect(shot.children).toContainEqual(expect.objectContaining({ kind: "image", path }));
  });

  it("offers no attach button for a picture over the size limit", async () => {
    const box = await app({ attachMaxKilobytes: 10 }, { bytes: 40_000 });
    await command(box);
    await command(box, "shot");
    const shot = group(panel(box), "desktop") as Extract<Node, { kind: "group" }>;
    expect(JSON.stringify(shot.children)).toContain("Too large to attach");
    expect(JSON.stringify(shot.children)).not.toContain("client:attach");
  });

  it("takes every viewport with `shots` and a page typed in the panel", async () => {
    const box = await app();
    await command(box);
    await command(box, "shots");
    expect(
      box.engineCalls().map((call) => call.find((arg) => arg.startsWith("--window-size="))),
    ).toEqual(["--window-size=390,844", "--window-size=768,1024", "--window-size=1280,800"]);
    for (const name of ["mobile", "tablet", "desktop"])
      expect(group(panel(box), name)).toBeDefined();
    await typed(box, "page", "settings");
    expect(target(box)).toBe(`${box.preview.server.url}/settings`);
    expect(windowSize(box)).toBe("--window-size=1280,800");
    expect(labels(panel(box))).toContain("Screenshot a page (now /settings)");
    await typed(box, "page", "/a b");
    expect(texts(panel(box)).join("\n")).toContain("The page must start with one /");
  });

  it("presses: a viewport button, Discard, Stop and Start again", async () => {
    const box = await app();
    await command(box);
    await press(box, "shot:tablet");
    expect(windowSize(box)).toBe("--window-size=768,1024");
    const path =
      box
        .engineCalls()
        .at(-1)
        ?.find((arg) => arg.startsWith("--screenshot="))
        ?.slice(13) ?? "";
    expect(existsSync(path)).toBe(true);
    await press(box, `discard:${path.split("/").at(-1)}`);
    expect(existsSync(path)).toBe(false);
    expect(group(panel(box), "tablet")).toBeUndefined();
    await press(box, "stop");
    expect(box.preview.server.phase).toBe("stopped");
    expect(panel(box).find((node) => node.kind === "badges")).toMatchObject({
      items: [{ label: "Stopped" }, { label: expect.any(String) }],
    });
    expect(labels(panel(box))).not.toContain("mobile 390x844");
    await press(box, "start");
    expect(box.preview.server.phase).toBe("ready");
  });

  it("refuses a picture while the server is stopped", async () => {
    const box = await app();
    await command(box, "stop");
    await command(box, "shot");
    expect(texts(panel(box)).join("\n")).toContain("The dev server is not running");
  });

  it("shows how pictures are taken when there is no browser: the agent's tools, or what to install", async () => {
    const box = await app(
      { engine: "/nonexistent/browser" },
      { installed: ["browser.open", "browser.screenshot"] },
    );
    await command(box);
    const insert = panel(box).find((node) => node.nodeId.startsWith("client:insert:"));
    expect(insert).toMatchObject({ label: "Ask the agent to screenshot" });
    expect(insert?.nodeId).toContain(`Open ${box.preview.server.url}/ with browser.open`);
    await command(box, "shot");
    expect(texts(panel(box)).join("\n")).toContain("Call browser.open");
    const bare = await app({ engine: "/nonexistent/browser" });
    await command(bare);
    expect(texts(panel(bare)).join("\n")).toContain("No browser to take pictures with");
    expect(panel(bare).some((node) => node.nodeId.startsWith("client:insert:"))).toBe(false);
  });

  it("draws plain text where the client has no code or badge nodes", async () => {
    const box = await app();
    const plain = Object.assign(Object.create(Object.getPrototypeOf(box.preview)), box.preview, {
      drawn: { code: false, image: false, badges: false },
    });
    await plain.command("occurrence", scope, "", 60000, signal());
    const kinds = new Set(flat(panel(box)).map((node) => node.kind));
    expect(kinds.has("badges")).toBe(false);
    expect(kinds.has("code")).toBe(false);
    expect(texts(panel(box))[0]).toMatch(/^Running: http:\/\/localhost:\d+$/u);
  });

  it("rejects words it does not know", async () => {
    const box = await app();
    await command(box, "fly");
    expect(texts(panel(box)).join("\n")).toContain("Use /preview [start");
  });
});

describe("the server as a host job", () => {
  it("reports output and ends cancelled when stopped from the Jobs tray", async () => {
    const box = await app();
    await command(box);
    const jobId = jobIdOf(box);
    expect(box.effects[0]).toMatchObject({
      kind: "job.register",
      title: expect.stringContaining("dev server"),
    });
    box.preview.stopFromHost("some-other-job");
    expect(box.preview.server.phase).toBe("ready");
    box.preview.stopFromHost(jobId);
    await eventually(() => expect(box.jobs.at(-1)).toMatchObject({ jobId, status: "cancelled" }));
    expect(box.preview.server.running).toBe(false);
    expect(
      box.jobs
        .filter((job) => job.jobId === jobId && job.append)
        .map((job) => job.append)
        .join(""),
    ).toContain("starting dev server");
  });

  it("is left out of the tray when hostJobs is off", async () => {
    const box = await app({ hostJobs: false });
    await command(box);
    expect(box.effects).toEqual([]);
    expect(box.jobs).toEqual([]);
  });

  it("reports a crash after it listened as failed", async () => {
    const box = await app();
    await command(box);
    const jobId = jobIdOf(box);
    process.kill(
      -(box.preview.server as unknown as { child: { pid: number } }).child.pid,
      "SIGKILL",
    );
    await eventually(() => expect(box.jobs.at(-1)).toMatchObject({ jobId, status: "failed" }));
    expect(box.preview.server.phase).toBe("failed");
  });
});
