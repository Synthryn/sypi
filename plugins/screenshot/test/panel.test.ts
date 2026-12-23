import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { declarations } from "../src/declarations.ts";
import { configuration, DEFAULTS } from "../src/config.ts";
import { app, cleanup, machine } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

/** What each capture program was asked, without its name and the file. */
const flags = (box: { calls(): string[] }) =>
  box.calls().map((line) => line.split(" ").slice(1, -1).join(" "));

it("/shot saves into the data folder and the panel offers the picture with Attach, Copy path and Discard", async () => {
  const box = machine();
  const shots = app(box);
  expect(await shots.command("screen")).toEqual({ status: "captured" });
  const [name] = readdirSync(box.data);
  const path = join(box.data, name ?? "");
  expect(shots.texts()[0]).toMatch(
    /^Saved shot-\d{8}-\d{6}-\d{3}\.png \(screen, 64x48, \d+ KB\)$/u,
  );
  expect(shots.images()).toEqual([path]);
  expect(shots.buttons()).toEqual([
    `client:attach:${path}`,
    `client:copy:${path}`,
    `discard:${name}`,
    "shot:region",
    "shot:window",
    "shot:screen",
  ]);
  expect(shots.texts().at(-1)).toContain("Over SSH that is the remote host");
});

it("/shot takes its mode and delay from the arguments, the settings otherwise, and refuses nonsense", async () => {
  const box = machine();
  const shots = app(box, { mode: "window" });
  await shots.command("");
  await shots.command("screen");
  await shots.command("region 0");
  await shots.command("window 99");
  expect(flags(box)).toEqual(["-x -t png -i -w", "-x -t png", "-x -t png -i -s"]);
  expect(shots.texts()[0]).toBe("Use /shot [region|window|screen] [delay seconds].");
});

it("the fixed commands capture their own mode", async () => {
  const box = machine();
  const shots = app(box);
  await shots.command("", "shot-window");
  await shots.command("", "shot-screen");
  expect(flags(box)).toEqual(["-x -t png -i -w", "-x -t png"]);
});

it("a cancelled /shot says so in the panel and keeps the earlier picture", async () => {
  const box = machine();
  const shots = app(box);
  await shots.command("screen");
  box.behave("cancel");
  expect(await shots.command("region")).toEqual({ status: "cancelled" });
  expect(shots.texts()[0]).toBe("Cancelled, nothing was saved.");
  expect(shots.images()).toHaveLength(1);
});

it("a refused /shot puts the reason in the panel", async () => {
  const shots = app(machine([]), { backend: "auto" });
  expect(await shots.command("screen")).toEqual({ status: "refused" });
  expect(shots.texts()[0]).toContain("No screen capture tool was found");
  expect(shots.images()).toEqual([]);
});

it("the panel's capture buttons take a picture and Discard deletes only plugin-made files", async () => {
  const box = machine();
  const shots = app(box);
  await shots.command("region");
  await shots.press("shot:screen");
  expect(readdirSync(box.data).filter((name) => name.endsWith(".png"))).toHaveLength(2);
  const kept = readdirSync(box.data).toSorted()[0] ?? "";
  writeFileSync(join(box.data, "notes.txt"), "keep");
  await shots.press(`discard:${basename(shots.images()[0] ?? "")}`);
  expect(shots.texts()[0]).toBe("Discarded.");
  expect(shots.images()).toEqual([]);
  await shots.press("discard:notes.txt");
  await shots.press("discard:../../etc/passwd");
  expect(existsSync(join(box.data, "notes.txt"))).toBe(true);
  expect(readdirSync(box.data)).toContain(kept);
});

it("only the newest keepLast pictures stay", async () => {
  const box = machine();
  const shots = app(box, { keepLast: 2 });
  for (let n = 0; n < 4; n++) await shots.command("screen");
  const left = readdirSync(box.data).filter((name) => name.startsWith("shot-"));
  expect(left).toHaveLength(2);
  expect(left).toContain(basename(shots.images()[0] ?? ""));
});

it("labels, title, preview, hint and saved line are settings and take effect on the next panel", async () => {
  const box = machine();
  const shots = app(box);
  await shots.command("screen");
  expect(shots.labels()).toContain("Attach to message");
  shots.setConfig({
    attachLabel: "Send to chat",
    regionLabel: "Pick area",
    preview: false,
    hostNote: "Taken on the build box.",
    savedFormat: "{name}: {size}",
  });
  await shots.command("screen");
  expect(shots.labels()).toContain("Send to chat");
  expect(shots.labels()).toContain("Pick area");
  expect(shots.images()).toEqual([]);
  expect(shots.texts().at(-1)).toBe("Taken on the build box.");
  expect(shots.texts()[0]).toMatch(/^shot-\d{8}-\d{6}-\d{3}\.png: 64x48, \d+ KB$/u);
});

it("a client that draws no pictures gets no picture node", async () => {
  const shots = app(machine(), {}, { image: false });
  await shots.command("screen");
  expect(shots.images()).toEqual([]);
  expect(shots.buttons()[0]).toMatch(/^client:attach:/u);
});

it("with sendToModel never the capture returns the path and says the picture is not visible", async () => {
  const box = machine();
  const shots = app(box, { sendToModel: "never" });
  const result = await shots.call({ mode: "screen" });
  expect(result.status).toBe("captured");
  expect(result.text).toContain("(64x48)");
  expect(result.paths).toHaveLength(1);
  expect(result.text).toContain("You cannot view it");
  expect(shots.images()).toEqual(result.paths);
});

it("modelTool off or plugin off: the model's call captures nothing and says why", async () => {
  const box = machine();
  const shots = app(box, { modelTool: false });
  const refused = await shots.call({ mode: "screen" });
  expect(refused).toMatchObject({ status: "refused", paths: [] });
  expect(refused.text).toContain("modelTool is off");
  shots.setConfig({ enabled: false });
  expect((await shots.call({})).text).toContain("turned off");
  expect(box.calls()).toEqual([]);
});

it("a second capture while one waits is refused", async () => {
  const box = machine();
  box.behave("slow");
  const stop = new AbortController();
  const shots = app(box);
  const first = shots.call({ mode: "region" }, stop.signal);
  await eventually(() => expect(box.calls().length === 1).toBe(true));
  expect((await shots.call({ mode: "region" })).text).toContain("already waiting");
  stop.abort();
  await first;
});

it("every call of the model's tool asks for approval, and each command is declared", () => {
  const tool = manifest.tools[0];
  expect(tool?.consent).toEqual({ family: "plugin", capability: "tool.invoke", everyCall: true });
  const commands = declarations.flatMap((item) => (item.kind === "command" ? [item.name] : []));
  expect(commands).toEqual(["shot", "shot-region", "shot-window", "shot-screen"]);
});

it("settings are checked", () => {
  expect(configuration(null)).toBe(DEFAULTS);
  expect(configuration({ delaySeconds: 3, format: "jpg" })).toEqual({
    ...DEFAULTS,
    delaySeconds: 3,
    format: "jpg",
  });
  for (const bad of [
    { delaySeconds: 31 },
    { mode: "tab" },
    { backend: "scrot" },
    { path: ["relative"] },
    { environment: ["PATH=/x"] },
    { title: "a\nb" },
    { nothing: 1 },
  ])
    expect(() => configuration(bad)).toThrow(/Invalid screenshot configuration/u);
});

it("a capture over the attach limit is shrunk with the machine's resizer and the panel attaches the copy", async () => {
  const box = machine(["screencapture", "sips"], [640, 480]);
  const shots = app(box, { attachBytes: 1000, attachMaxPixels: 300, attachQuality: 50 });
  await shots.command("screen");
  const [name] = readdirSync(box.data).filter((n) => !n.includes("-attach"));
  const copy = join(box.data, (name ?? "").replace(".png", "-attach.jpg"));
  expect(box.calls()[1]).toMatch(
    /^sips -s format jpeg -s formatOptions 50 -Z 300 \/.*\.png --out /u,
  );
  expect(shots.buttons()).toEqual([
    `client:attach:${copy}`,
    `client:copy:${join(box.data, name ?? "")}`,
    `discard:${name}`,
    "shot:region",
    "shot:window",
    "shot:screen",
  ]);
  expect(shots.images()).toEqual([copy]);
  expect(shots.texts()[1]).toMatch(/^Attaches as a smaller copy: 16x12, \d+ KB$/u);
  const result = await shots.call({ mode: "screen" });
  expect(result.paths[0]).toMatch(/-attach\.jpg$/u);
  await shots.press(`discard:${basename(shots.images()[0] ?? "").replace("-attach.jpg", ".png")}`);
  expect(existsSync(copy)).toBe(true);
  await shots.press(`discard:${name}`);
  expect(existsSync(copy)).toBe(false);
});

it("with nothing to shrink a big capture says so, offers no Attach and the model's result is empty of paths", async () => {
  const box = machine(["screencapture"], [640, 480]);
  const shots = app(box, { attachBytes: 1000 });
  await shots.command("screen");
  expect(shots.texts()[1]).toMatch(
    /^Too large to attach \(\d+ KB, the limit is 1 KB\) and no resizer/u,
  );
  expect(shots.buttons().filter((id) => id.startsWith("client:attach:"))).toEqual([]);
  expect(shots.images()).toEqual([]);
  const result = await shots.call({ mode: "screen" });
  expect(result.paths).toEqual([]);
  expect(result.text).toContain("too large to attach");
});

it("pruning removes a picture's smaller copy with it", async () => {
  const box = machine(["screencapture", "sips"], [640, 480]);
  const shots = app(box, { attachBytes: 1000, keepLast: 1 });
  await shots.command("screen");
  await shots.command("screen");
  expect(readdirSync(box.data)).toHaveLength(2);
});
