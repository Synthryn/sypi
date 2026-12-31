import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { expect, it } from "vitest";
import { shippedCatalog } from "../../../../apps/sypi/src/actions/defaults.ts";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { formatChord } from "../../../../apps/sypi/src/actions/chord-text.ts";

const PAGE = new URL("../../../../docs/keyboard.md", import.meta.url);
const START = "<!-- default keys: start -->";
const END = "<!-- default keys: end -->";

function tables(): string {
  const groups = new Map<string, string[]>();
  for (const action of shippedCatalog(defaultConfig(homedir())).actions) {
    if (action.keys.length === 0) continue;
    const scope = action.keyScope ?? "global";
    const keys = action.keys.map((chord) => formatChord(chord)).join(", ");
    const line = `- ${keys}: ${action.title} (\`${action.id}\`)`;
    groups.set(scope, [...(groups.get(scope) ?? []), line]);
  }
  return [...groups]
    .map(([scope, lines]) => `### Scope: ${scope}\n\n${lines.join("\n")}`)
    .join("\n\n");
}

it("docs/keyboard.md quotes the notice two bindings of one chord bring", () => {
  const { actions } = testConfig({
    actions: {
      keymap: { "palette.open": { keys: ["f9"] }, "settings.open": { keys: ["f9"] } },
    },
  });
  const { clashes } = shippedCatalog(defaultConfig(homedir()), actions);
  const quoted = readFileSync(PAGE, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("key "));
  expect(quoted).toEqual(clashes);
});

it("docs/keyboard.md lists the keys of every action as the catalogue has them", async () => {
  const page = readFileSync(PAGE, "utf8");
  const head = page.slice(0, page.indexOf(START) + START.length);
  const tail = page.slice(page.indexOf(END));
  await expect(`${head}\n\n${tables()}\n\n${tail}`).toMatchFileSnapshot(
    "../../../../docs/keyboard.md",
  );
});
