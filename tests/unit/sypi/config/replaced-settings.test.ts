import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { turnsClock } from "../../../../apps/sypi/src/config/domains/turns.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function globalFile() {
  const root = mkdtempSync(join(tmpdir(), "sypi-replaced-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  return {
    write: (text: string) => writeFileSync(join(home, "config", "a.toml"), text),
    open: () => new Settings({ registry: SETTINGS, home, workspace: join(root, "work") }),
  };
}

it("reads a saved statusline.clock24h as turns.clock", () => {
  const { write, open } = globalFile();
  write("[statusline]\nclock24h = true\n");
  const old = open();
  expect(old.get(turnsClock)).toBe("24h");
  expect(old.problems[0]?.message).toContain('turns.clock = "24h"');
  old.close();
  // The new key the file sets itself wins over the carried one.
  write('[statusline]\nclock24h = false\n[turns]\nclock = "24h"\n');
  const both = open();
  expect(both.get(turnsClock)).toBe("24h");
  both.close();
  // Control: no saved value is 12-hour with no notice.
  write("");
  const none = open();
  expect(none.get(turnsClock)).toBe("12h");
  expect(none.problems).toEqual([]);
  none.close();
});
