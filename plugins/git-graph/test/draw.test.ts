import { afterAll, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { layoutLanes } from "../src/lanes.ts";
import { readLog } from "../src/log.ts";
import { graphPicture } from "../src/picture.ts";
import { graphLines } from "../src/text.ts";
import { cleanup, fixture, NOW } from "./helpers.ts";
import { decode } from "./png.ts";

afterAll(cleanup);
const query = { range: "", author: "", path: "", skip: 0, limit: 50 };
const rowsOf = async (workspace: string, filter: Partial<typeof query> = {}) =>
  layoutLanes((await readLog(workspace, { ...query, ...filter }, "all")).commits);

it("writes one aligned line per commit with lanes, hash, refs, subject, author and age", async () => {
  const { workspace, sha } = fixture();
  const lines = graphLines(await rowsOf(workspace), configuration(null), NOW);
  expect(lines).toHaveLength(8);
  const merge = lines.find((line) => line.includes("Merge feature"));
  expect(merge).toContain((sha["M"] as string).slice(0, 7));
  expect(merge).toContain("◉");
  expect(merge).toContain("alice · 1w ago");
  expect(lines.find((line) => line.includes("Rename a"))).toContain("(HEAD -> main)");
  expect(lines.find((line) => line.includes("Add b"))).toContain("(tag: v1)");
  const columns = new Set(lines.map((line) => line.search(/[0-9a-f]{7}/u)));
  expect(columns.size).toBe(1);
});

it("changes what a line shows with the settings", async () => {
  const { workspace, sha } = fixture();
  const rows = await rowsOf(workspace);
  const plain = configuration({
    showAuthor: false,
    showTime: false,
    showRefs: false,
    hashLength: 10,
    commitGlyph: "o",
  });
  const lines = graphLines(rows, plain, NOW);
  const root = lines.find((line) => line.includes("Add a")) as string;
  expect(root).toContain((sha["A"] as string).slice(0, 10));
  expect(root).not.toContain("alice");
  expect(lines.some((line) => line.includes("HEAD"))).toBe(false);
  expect(lines[0]?.startsWith("o")).toBe(true);
  const dated = graphLines(rows, configuration({ timeStyle: "date" }), NOW);
  expect(dated.find((line) => line.includes("Add a"))).toContain("2023-11-14");
});

it("draws a PNG as wide as the setting, one row per commit, in the lane colours", async () => {
  const { workspace } = fixture();
  const rows = await rowsOf(workspace);
  const config = configuration({ imageWidth: 900, rowHeight: 30, laneWidth: 20, theme: "dark" });
  const { png, width, height } = graphPicture(rows, config, NOW, undefined);
  const image = decode(png);
  expect([image.width, image.height]).toEqual([width, height]);
  expect(width).toBe(900);
  expect(height).toBe(rows.length * 30 + 8);
  expect(image.pixel(0, 0)).toEqual([0x19, 0x19, 0x19, 255]);
  // The first row's node sits in lane 0: x = 10 + 20 / 2, y = 4 + 30 / 2.
  const node = image.pixel(20, 19);
  expect(node.slice(0, 3)).toEqual([0x4f, 0x9c, 0xf9]);
});

it("repaints with another theme and other lane colours", async () => {
  const { workspace } = fixture();
  const rows = await rowsOf(workspace);
  const light = decode(graphPicture(rows, configuration({ theme: "light" }), NOW, undefined).png);
  expect(light.pixel(0, 0)).toEqual([0xf5, 0xf2, 0xec, 255]);
  const colored = decode(
    graphPicture(rows, configuration({ laneColors: ["#ff0000"] }), NOW, undefined).png,
  );
  expect(colored.pixel(18, 16).slice(0, 3)).toEqual([255, 0, 0]);
});

it("highlights the selected commit's row and moves nodes with the lane width", async () => {
  const { workspace } = fixture();
  const rows = await rowsOf(workspace);
  const second = rows[1]?.commit.hash;
  const base = configuration({ rowHeight: 24, laneWidth: 16 });
  const plain = decode(graphPicture(rows, base, NOW, undefined).png);
  const picked = decode(graphPicture(rows, base, NOW, second).png);
  // Far right of row 1 (y = 4 + 24 + 12): the row background is raised only when selected.
  expect(plain.pixel(600, 40).slice(0, 3)).toEqual([0x19, 0x19, 0x19]);
  expect(picked.pixel(600, 40).slice(0, 3)).toEqual([0x2a, 0x2a, 0x2e]);
  const wide = decode(
    graphPicture(rows, configuration({ rowHeight: 24, laneWidth: 40 }), NOW, undefined).png,
  );
  expect(wide.pixel(30, 16).slice(0, 3)).toEqual([0x4f, 0x9c, 0xf9]);
  expect(plain.pixel(30, 16).slice(0, 3)).not.toEqual([0x4f, 0x9c, 0xf9]);
});

it("draws accented author names without failing", async () => {
  const { workspace } = fixture();
  const rows = (await rowsOf(workspace)).map((row) => ({
    ...row,
    commit: { ...row.commit, author: "Zoë Müller", subject: "Fix ünïcode → ok" },
  }));
  expect(graphPicture(rows, configuration(null), NOW, undefined).png.length).toBeGreaterThan(100);
});
