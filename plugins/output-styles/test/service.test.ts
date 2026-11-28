import { afterEach, expect, test } from "vitest";
import { rig, scopeOf } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
const box = (over: Parameters<typeof rig>[0] = {}) => {
  const made = rig(over);
  boxes.push(made);
  return made;
};
afterEach(() => boxes.splice(0).forEach((made) => made.remove()));

const press = (b: ReturnType<typeof rig>, nodeId: string, session = "session-1") =>
  b.service.action({
    occurrenceId: "occ",
    scope: scopeOf(session),
    nodeId,
    value: { kind: "press" },
  } as never);
const added = async (b: ReturnType<typeof rig>, session?: string) => {
  const out = await b.service.hook("occ", b.request(session));
  return out.status === "replaced" ? out.value.instructions : [];
};

test("the default style adds nothing to the request", async () => {
  expect(await added(box())).toEqual([]);
});

test("/style <name> adds that style's instruction from then on, for that session only", async () => {
  const b = box();
  await b.service.command("occ", scopeOf(), "learning");
  const [instruction] = await added(b);
  expect(instruction).toContain("TODO(human)");
  expect(await added(b, "session-2")).toEqual([]);
});

test("the instruction is added once per request and keeps the others", async () => {
  const b = box();
  await b.service.command("occ", scopeOf(), "concise");
  const first = await b.service.hook(
    "occ",
    b.request("session-1", "model.before_request", ["base"]),
  );
  if (first.status !== "replaced") throw new Error("expected a change");
  expect(first.value.instructions[0]).toBe("base");
  const again = await b.service.hook(
    "occ",
    b.request("session-1", "model.before_request", [...first.value.instructions]),
  );
  expect(again.status).toBe("unchanged");
});

test("the profile's defaultStyle applies until the session picks one", async () => {
  const b = box({ defaultStyle: "reviewer" });
  expect((await added(b))[0]).toContain("reviewer");
  await b.service.command("occ", scopeOf(), "default");
  expect(await added(b)).toEqual([]);
  b.configure({ defaultStyle: "plain" });
  expect(await added(b, "session-9")).toEqual([expect.stringContaining("plain")]);
});

test("a default naming a style that no longer exists falls back to nothing", async () => {
  expect(await added(box({ defaultStyle: "gone" }))).toEqual([]);
});

test("a pick survives a restart of the plugin", async () => {
  const b = box();
  await b.service.command("occ", scopeOf(), "pair");
  const after = await b.restarted().hook("occ", b.request());
  expect(after.status).toBe("replaced");
});

test("a style file is picked up without a restart and used", async () => {
  const b = box();
  b.writeStyle("haiku.md", "---\ndescription: Verse\n---\nAnswer in haiku.");
  await b.service.command("occ", scopeOf(), "");
  expect(b.panel()).toContain("haiku");
  expect(b.panel()).toContain("Verse");
  await press(b, "use:haiku");
  expect((await added(b))[0]).toContain("Answer in haiku.");
});

test("an unknown name is explained and changes nothing", async () => {
  const b = box();
  await b.service.command("occ", scopeOf(), "nonsense");
  expect(b.panel()).toContain("No style named");
  expect(await added(b)).toEqual([]);
});

test("the picker lists descriptions, marks the active style and previews on demand", async () => {
  const b = box();
  await b.service.command("occ", scopeOf(), "concise");
  expect(b.panel()).toContain("Short answers");
  expect(b.panel()).toContain("● concise");
  expect(b.panel()).not.toContain("Use concise");
  await press(b, "preview:reviewer");
  expect(b.panel()).toContain("Preview: reviewer");
  expect(b.panel()).toContain("careful code reviewer");
});

test("previewLines changes how much of the preview is drawn", async () => {
  const b = box({ previewLines: 1 });
  await b.service.command("occ", scopeOf(), "reviewer");
  expect(b.panel()).not.toContain("data loss");
  b.configure({ previewLines: 20 });
  await b.service.command("occ", scopeOf(), "");
  expect(b.panel()).toContain("data loss");
});

test("the status segment shows the active style in the configured format", async () => {
  const b = box();
  await b.service.command("occ", scopeOf(), "concise");
  expect(b.status()).toBe("◆ concise");
  b.configure({ statusFormat: "{style}!", glyph: "*" });
  await b.service.command("occ", scopeOf(), "");
  expect(b.status()).toBe("concise!");
});

test("the status segment is hidden for default unless asked for, and can be turned off", async () => {
  const b = box({ defaultStyle: "concise" });
  await b.service.hook("occ", b.request("session-1", "message.before_request"));
  expect(b.status()).toBe("◆ concise");
  await b.service.command("occ", scopeOf(), "default");
  expect(b.status()).toBe("");
  b.configure({ showDefaultInStatus: true });
  await b.service.command("occ", scopeOf(), "");
  expect(b.status()).toBe("◆ default");
  b.configure({ statusSegment: false });
  await b.service.command("occ", scopeOf(), "");
  expect(b.status()).toBe("");
});
