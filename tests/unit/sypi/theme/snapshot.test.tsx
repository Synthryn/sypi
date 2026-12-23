import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileTailwindSnapshot } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";
import { afterEach, describe, expect, it } from "vitest";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { tailwindOptions } from "../../../../apps/sypi/src/theme/snapshot.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { eventually } from "../../../helpers/eventually.ts";

const catalog = buildCatalog(builtinThemes());

function themeCss(id: string): string {
  const theme = catalog.get(id);
  if (theme === undefined) throw new Error(`no built-in theme ${id}`);
  return tailwindThemeCss(theme);
}
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

/** A directory holding the precompiled sheet of `css` for `classes`, as the build writes it. */
async function stored(css: string, classes: string[]): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "sypi-snapshot-"));
  directories.push(directory);
  const snapshot = await compileTailwindSnapshot({ theme: css }, classes);
  writeFileSync(join(directory, `${snapshot.key}.json`), JSON.stringify(snapshot));
  return directory;
}

function mountRow(tailwind: ReturnType<typeof tailwindOptions> | { readonly theme: string }) {
  return render(
    <div className="flex flex-row gap-3 p-1 bg-surface text-ink">
      <span>left</span>
      <span className="ml-2">right</span>
    </div>,
    { columns: 40, rows: 4, tailwind },
  );
}

async function frameOf(
  tailwind: ReturnType<typeof tailwindOptions> | { readonly theme: string },
): Promise<string> {
  const view = await mountRow(tailwind);
  const frame = view.frame();
  await view.unmount();
  return frame;
}

describe("precompiled theme stylesheet", () => {
  const css = themeCss("synthryn");

  it("lays out like the live compile, for classes in the sheet and for ones outside it", async () => {
    const directory = await stored(css, ["flex flex-row gap-3 p-1 bg-surface text-ink"]);
    const warm = tailwindOptions(css, directory);
    expect(warm.snapshot?.candidates).toContain("gap-3");
    const live = await frameOf({ theme: css });
    // A class outside the sheet is compiled off the frame and drawn on the next one.
    const view = await mountRow(warm);
    await eventually(() => expect(view.frame()).toBe(live));
    await view.unmount();
    expect(live).toMatch(/ left\s{3,}\s*right/u); // padding, gap and margin all took effect
  });

  it("carries no sheet for a theme the build did not precompile", async () => {
    const directory = await stored(css, ["flex"]);
    const paper = themeCss("paper");
    expect(tailwindOptions(paper, directory, "cache.json")).toEqual({
      theme: paper,
      snapshotFile: "cache.json",
    });
  });

  it("keeps a sheet it compiled itself in the cache file, then starts from it", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sypi-snapshot-"));
    directories.push(directory);
    const cacheFile = join(directory, "tailwind.json");
    const paper = themeCss("paper");
    const first = await mountRow(tailwindOptions(paper, join(directory, "none"), cacheFile));
    // SyTUI saves its sheet one second after the compile.
    await eventually(() => expect(readFileSync(cacheFile, "utf8")).toContain("gap-3"));
    await first.unmount();
    expect(await frameOf({ theme: paper, snapshotFile: cacheFile })).toBe(
      await frameOf({ theme: paper }),
    );
  });

  it("carries no sheet when the directory or the file is unusable", async () => {
    const directory = await stored(css, ["flex"]);
    expect(tailwindOptions(css, join(directory, "missing"), "cache.json")).toEqual({
      theme: css,
      snapshotFile: "cache.json",
    });
    const key = tailwindOptions(css, directory).snapshot?.key ?? "";
    writeFileSync(join(directory, `${key}.json`), "{not json");
    expect(tailwindOptions(css, directory, "cache.json")).toEqual({
      theme: css,
      snapshotFile: "cache.json",
    });
  });
});
