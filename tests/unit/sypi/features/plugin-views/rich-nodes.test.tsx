import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import { pictureWithin } from "../../../../../apps/sypi/src/features/plugin-views/rich-nodes.tsx";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
const scratch: string[] = [];
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function mountRoot(root: PublicClientNode, settings = {}, graphics = false) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    settings,
    columns: 90,
    rows: 40,
    graphics,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return m;
}
const group = (...children: PublicClientNode[]): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Panel",
  children,
});
const rowsOf = (frame: string) => frame.split("\n");

describe("a package's rich panel nodes", () => {
  it("draws a diff with its file header and coloured change rows", async () => {
    const m = await mountRoot(
      group({
        kind: "diff",
        nodeId: "d",
        label: "AGENTS.md",
        text: "@@ -1,2 +1,2 @@\n keep\n-old line\n+new line",
      }),
    );
    const frame = m.view.frame();
    expect(frame).toContain("AGENTS.md");
    expect(frame).toContain("old line");
    expect(frame).toContain("new line");
    expect(frame).not.toContain("@@");
  });

  it("aligns table columns and right-aligns the column that asks for it", async () => {
    const m = await mountRoot(
      group({
        kind: "table",
        nodeId: "t",
        columns: [
          { label: "Job", align: "left" },
          { label: "Ms", align: "right" },
        ],
        rows: [
          ["build", "5"],
          ["a-much-longer-job", "1200"],
        ],
      }),
    );
    const rows = rowsOf(m.view.frame());
    const end = (text: string) => {
      const row = rows.find((line) => line.includes(text)) ?? "";
      return row.indexOf(text) + text.length;
    };
    expect(end("1200")).toBe(end("5"));
    expect(end("Ms")).toBe(end("5"));
  });

  it("never cuts a table's columns off on a narrow window: each row becomes label and value lines", async () => {
    const root = group({
      kind: "table",
      nodeId: "t",
      columns: ["Service", "Region", "Latency", "Owner"].map((label) => ({
        label,
        align: "left" as const,
      })),
      rows: [["checkout-api-gateway", "eu-central-1", "182 ms", "payments-platform-team"]],
    });
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ root })] });
    const release = holdBack(fake);
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
      columns: 45,
      rows: 60,
    });
    release(m);
    unmount = () => m.view.unmount();
    await m.settle();
    const frame = m.view.frame();
    for (const text of ["Service", "checkout-api-gateway", "Latency", "182 ms", "Owner"])
      expect(frame).toContain(text);
    expect(frame).toMatch(/Owner\s+payments-platform/u);
  });

  it("draws code with its text", async () => {
    const m = await mountRoot(
      group({ kind: "code", nodeId: "c", language: "ts", text: "const answer = 42;" }),
    );
    expect(m.view.frame()).toContain("const answer = 42;");
  });

  it("draws a progress bar whose width and glyphs are settings", async () => {
    const node: PublicClientNode = {
      kind: "progress",
      nodeId: "p",
      label: "Index",
      value: 1,
      max: 2,
    };
    const first = await mountRoot(group(node));
    const frame = first.view.frame();
    expect(frame).toContain("Index");
    expect(frame).toContain("50%");
    expect(frame.match(/█/gu)?.length).toBe(10);
    await unmount?.();
    const second = await mountRoot(group(node), {
      pluginViews: {
        progressWidth: 8,
        progressFill: "#",
        progressEmpty: "-",
        progressPercent: false,
      },
    });
    const changed = second.view.frame();
    expect(changed).toContain("####----");
    expect(changed).not.toContain("50%");
  });

  it("draws a row of badges", async () => {
    const m = await mountRoot(
      group({
        kind: "badges",
        nodeId: "b",
        items: [
          { label: "clean", tone: "success" },
          { label: "3 behind", tone: "warning" },
        ],
      }),
    );
    expect(m.view.frame()).toContain("clean");
    expect(m.view.frame()).toContain("3 behind");
  });

  it("refuses a picture outside the workspace and the package's data folder", async () => {
    const m = await mountRoot(
      group({ kind: "image", nodeId: "i", path: "/etc/hosts", alt: "hosts" }),
    );
    expect(m.view.frame()).toContain("outside the workspace");
  });
});

const roots = () => {
  const base = mkdtempSync(join(tmpdir(), "panel-images-"));
  scratch.push(base);
  const inside = join(base, "data");
  mkdirSync(inside);
  writeFileSync(join(inside, "a.png"), "x");
  writeFileSync(join(base, "secret.png"), "x");
  symlinkSync(join(base, "secret.png"), join(inside, "link.png"));
  return { base, inside };
};

/** A 4:1 picture inside the workspace, drawn in a panel; the row its caption lands on grows with the picture. */
async function captionRow(settings: Record<string, Record<string, unknown>>): Promise<number> {
  const folder = mkdtempSync(join(process.cwd(), ".panel-image-"));
  try {
    writeFileSync(join(folder, "wide.png"), samplePng(400, 100));
    const m = await mountRoot(
      group({ kind: "image", nodeId: "i", path: join(folder, "wide.png"), alt: "graph" }),
      settings,
      true,
    );
    // The picture is read from disk and then shrunk to the measured panel: wait until its caption stops moving.
    let last = -1;
    for (let stable = 0, attempt = 0; attempt < 40; attempt++) {
      await m.settle();
      const at = rowsOf(m.view.frame()).findIndex((line) => line.includes("wide.png"));
      stable = at >= 0 && at === last ? stable + 1 : 0;
      if (stable >= 3) return at;
      last = at;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error("the picture never appeared");
  } finally {
    await unmount?.();
    unmount = undefined;
    rmSync(folder, { recursive: true, force: true });
  }
}

describe("a picture in a panel", () => {
  it("fills the panel, not the transcript's picture width, and its own setting narrows it", async () => {
    const filled = await captionRow({});
    // A narrow transcript image limit does not shrink the panel's picture.
    expect(await captionRow({ images: { maxColumns: 10 } })).toBe(filled);
    // The panel's own limit does; 0 means the whole panel.
    expect(await captionRow({ pluginViews: { imageMaxColumns: 20 } })).toBeLessThan(filled);
    expect(await captionRow({ pluginViews: { imageMaxColumns: 0 } })).toBe(filled);
  });

  it("stays within the renderer's pixel limit at the cell size setting", async () => {
    // 90 columns of 64-pixel cells would be 5760 pixels: the box is held to 4096 / 64 = 64 columns.
    const held = await captionRow({ pluginViews: { imageCellPixels: 64 } });
    expect(held).toBeLessThan(await captionRow({ pluginViews: { imageCellPixels: 8 } }));
  });

  it("is a wider box than the transcript's 48 columns on a wide window", async () => {
    const capped = await captionRow({ pluginViews: { imageMaxColumns: 48 } });
    expect(await captionRow({})).toBeGreaterThan(capped);
  });
});

describe("which pictures a package may show", () => {
  it("takes a relative or an absolute path inside a root", async () => {
    const { inside } = roots();
    expect(await pictureWithin("a.png", [inside])).toMatch(/a\.png$/u);
    expect(await pictureWithin(join(inside, "a.png"), [inside])).toMatch(/a\.png$/u);
  });

  it("refuses a missing file, another folder and a link that leaves the root", async () => {
    const { base, inside } = roots();
    expect(await pictureWithin("nope.png", [inside])).toBeUndefined();
    expect(await pictureWithin(join(base, "secret.png"), [inside])).toBeUndefined();
    expect(await pictureWithin("link.png", [inside])).toBeUndefined();
  });
});
