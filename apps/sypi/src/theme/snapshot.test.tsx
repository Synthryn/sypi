import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileTailwindSnapshot } from "sytui";
import { render } from "sytui/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tailwindThemeCss } from "./css.ts";
import { buildCatalog } from "./registry.ts";
import { tailwindOptions } from "./snapshot.ts";
import { builtinThemes } from "./themes/builtin.ts";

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

function mountRow(tailwind: ReturnType<typeof tailwindOptions>) {
  return render(
    <div className="flex flex-row gap-3 p-1 bg-surface text-ink">
      <span>left</span>
      <span className="ml-2">right</span>
    </div>,
    { columns: 40, rows: 4, tailwind },
  );
}

async function frameOf(tailwind: ReturnType<typeof tailwindOptions>): Promise<string> {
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
    await vi.waitFor(() => expect(view.frame()).toBe(live));
    await view.unmount();
    expect(live).toMatch(/ left\s{3,}\s*right/u); // padding, gap and margin all took effect
  });

  it("carries no sheet for a theme the build did not precompile", async () => {
    const directory = await stored(css, ["flex"]);
    expect(tailwindOptions(themeCss("paper"), directory)).toEqual({ theme: themeCss("paper") });
  });

  it("carries no sheet when the directory or the file is unusable", async () => {
    const directory = await stored(css, ["flex"]);
    expect(tailwindOptions(css, join(directory, "missing"))).toEqual({ theme: css });
    const key = tailwindOptions(css, directory).snapshot?.key ?? "";
    writeFileSync(join(directory, `${key}.json`), "{not json");
    expect(tailwindOptions(css, directory)).toEqual({ theme: css });
  });
});
