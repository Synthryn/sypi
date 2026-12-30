import { existsSync, readdirSync } from "node:fs";
import type * as Timers from "node:timers/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { app, cleanup, machine } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

vi.mock("node:timers/promises", async (original) => {
  const real = await original<typeof Timers>();
  return { ...real, setTimeout: vi.fn<typeof real.setTimeout>(real.setTimeout) };
});
afterEach(cleanup);
afterEach(() => vi.unstubAllEnvs());

const files = (box: { data: string }) => (existsSync(box.data) ? readdirSync(box.data) : []);

it("macOS screencapture is asked for a region, a window or the screen with the right flags", async () => {
  const box = machine();
  const shots = app(box);
  for (const mode of ["region", "window", "screen"])
    expect((await shots.call({ mode })).status).toBe("captured");
  const [region, window, screen] = box.calls().map((line) => line.split(" ").slice(1, -1));
  expect(region).toEqual(["-x", "-t", "png", "-i", "-s"]);
  expect(window).toEqual(["-x", "-t", "png", "-i", "-w"]);
  expect(screen).toEqual(["-x", "-t", "png"]);
});

it("format and cursor settings change what the capture program is asked for and what is saved", async () => {
  const box = machine();
  const shots = app(box, { format: "jpg", cursor: true });
  const result = await shots.call({ mode: "screen" });
  expect(box.calls()[0]?.split(" ").slice(1, -1)).toEqual(["-x", "-C", "-t", "jpg"]);
  expect(result.paths[0]).toMatch(/\/shot-\d{8}-\d{6}-\d{3}\.jpg$/u);
});

it("grim takes a region in two steps (slurp picks, grim captures) and the screen in one", async () => {
  const box = machine(["grim", "slurp"]);
  const shots = app(box, { backend: "grim" });
  await shots.call({ mode: "region" });
  await shots.call({ mode: "screen" });
  const [pick, grab, whole] = box.calls();
  expect(pick).toBe("slurp");
  expect(grab).toMatch(/^grim -t png -g 10,20 300x200 \/.*\.png$/u);
  expect(whole).toMatch(/^grim -t png \/.*\.png$/u);
});

it("a window cannot be taken by grim: the result names a tool that can", async () => {
  const box = machine(["grim", "slurp"]);
  const result = await app(box, { backend: "grim" }).call({ mode: "window" });
  expect(result.status).toBe("refused");
  expect(result.text).toContain("grim cannot capture a window");
  expect(box.calls()).toEqual([]);
});

it("grim without slurp refuses a region but still takes the screen", async () => {
  const box = machine(["grim"]);
  const shots = app(box, { backend: "grim" });
  expect((await shots.call({ mode: "region" })).status).toBe("refused");
  expect((await shots.call({ mode: "screen" })).status).toBe("captured");
});

it("gnome-screenshot and import get their own flags", async () => {
  const box = machine(["gnome-screenshot", "import"]);
  await app(box, { backend: "gnome-screenshot", cursor: true }).call({ mode: "window" });
  await app(box, { backend: "import" }).call({ mode: "screen" });
  await app(box, { backend: "import" }).call({ mode: "region" });
  const [gnome, root, drag] = box.calls().map((line) => line.split(" ").slice(0, -1).join(" "));
  expect(gnome).toBe("gnome-screenshot -p -w -f");
  expect(root).toBe("import -window root");
  expect(drag).toBe("import");
});

it("leaving the picker is a cancel, not a failure, and nothing is left behind", async () => {
  const box = machine();
  box.behave("cancel");
  const shots = app(box);
  const result = await shots.call({ mode: "region" });
  expect(result.status).toBe("cancelled");
  expect(result.paths).toEqual([]);
  expect(files(box)).toEqual([]);
});

it("a capture tool that complains is a refusal with its words, the desktop hint, the remote-host note and the sandbox that may have caused it", async () => {
  vi.stubEnv("SYPI_PLUGIN_SANDBOX_NOTE", "held by the sandbox");
  const box = machine();
  box.behave("fail");
  const result = await app(box).call({ mode: "screen" });
  expect(result.status).toBe("refused");
  expect(result.text).toContain("could not create image from display");
  expect(result.text).toContain("not the computer in front of you");
  expect(result.text).toContain("held by the sandbox");
  expect(files(box)).toEqual([]);
});

it("with no capture tool at all the result explains what to install and where capture happens", async () => {
  const box = machine([]);
  const result = await app(box, { backend: "auto" }).call({ mode: "screen" });
  expect(result.status).toBe("refused");
  expect(result.text).toMatch(/No screen capture tool was found.*gnome-screenshot/u);
  expect(result.text).toContain("remote host");
});

it("a delay waits before the tool runs; a stop during it captures nothing", async () => {
  const box = machine();
  const shots = app(box);
  const delay = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<number | undefined>();
  vi.mocked(sleep).mockImplementationOnce((ms) => {
    asked.resolve(ms);
    return delay.promise;
  });
  const delayed = shots.call({ mode: "screen", delaySeconds: 1 });
  expect(await asked.promise).toBe(1000);
  expect(box.calls()).toEqual([]);
  delay.resolve();
  await delayed;
  const stop = new AbortController();
  const waiting = shots.call({ mode: "screen", delaySeconds: 5 }, stop.signal);
  stop.abort();
  expect((await waiting).status).toBe("refused");
  expect(box.calls()).toHaveLength(1);
});

it("a capture that waits longer than the time left is stopped and says so", async () => {
  const box = machine();
  box.behave("slow");
  const result = await app(box).call({ mode: "screen" }, undefined, 3500);
  expect(result.status).toBe("refused");
  expect(result.text).toContain("no picture was taken");
});

it("a stop while the tool waits for the person ends it as a cancel", async () => {
  const box = machine();
  box.behave("slow");
  const stop = new AbortController();
  const shots = app(box);
  const waiting = shots.call({ mode: "region" }, stop.signal);
  await eventually(() => expect(box.calls().length === 1).toBe(true));
  stop.abort();
  expect((await waiting).status).toBe("cancelled");
});
