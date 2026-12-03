import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { app, cleanup, machine } from "./helpers.ts";

afterEach(cleanup);

it("by default the call returns the picture itself in the image read shape, and never returns only the path", async () => {
  const box = machine();
  const sent = await app(box).call({ mode: "screen" });
  expect(sent).toMatchObject({
    status: "captured",
    operation: "read-image",
    mimeType: "image/png",
  });
  const saved = readFileSync(join(box.data, readdirSync(box.data)[0] ?? ""));
  expect(Buffer.from(String(sent["data"]), "base64").equals(saved)).toBe(true);

  const kept = await app(machine(), { sendToModel: "never" }).call({ mode: "screen" });
  expect(kept.status).toBe("captured");
  expect(kept["data"]).toBeUndefined();
  expect(kept.paths).toHaveLength(1);
});

it("a capture over modelImageBytes is sent as the resizer's smaller copy, or not at all without one", async () => {
  const big = machine(["screencapture", "sips"], [640, 480]);
  const shrunk = await app(big, { modelImageBytes: 8000 }).call({ mode: "screen" });
  const copy = readFileSync(join(big.root, "small.png"));
  expect(Buffer.from(String(shrunk["data"]), "base64").equals(copy)).toBe(true);
  expect(shrunk["path"]).toMatch(/-model\.jpg$/u);

  const bare = await app(machine(["screencapture"], [640, 480]), { modelImageBytes: 8000 }).call({
    mode: "screen",
  });
  expect(bare.status).toBe("captured");
  expect(bare["data"]).toBeUndefined();
});

it("saveFolder gets a copy of every capture; an unusable folder refuses instead of losing it silently", async () => {
  const box = machine();
  const folder = join(box.root, "kept");
  await app(box, { saveFolder: folder }).call({ mode: "screen" });
  expect(readdirSync(folder)).toEqual([expect.stringMatching(/^shot-.*\.png$/u)]);

  const blocked = machine();
  const refused = await app(blocked, { saveFolder: join(blocked.root, "calls.log", "x") }).call({
    mode: "screen",
  });
  expect(refused.status).toBe("refused");
  expect(refused.text).toMatch(/Could not copy the capture/u);
});
