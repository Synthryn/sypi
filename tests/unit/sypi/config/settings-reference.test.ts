import { homedir } from "node:os";
import { expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import type { SettingDefinition } from "../../../../apps/sypi/src/config/registry.ts";

/** A string that only changes what SyPi says or draws: not a key, a path, a command or a name. */
const wording = (s: SettingDefinition): boolean =>
  s.type === "string" &&
  typeof s.default === "string" &&
  s.default !== "" &&
  !/(^keys\.|key|path|dir(ectory)?$|url|roots|command|writes|files$|color|background|priority|cwd)/i.test(
    s.id,
  ) &&
  !/^((alt|ctrl|shift)\+)+/.test(s.default);

/** Quoted, so that spaces at either end survive the formatter. */
const code = (value: unknown): string => {
  const text = JSON.stringify(value).replaceAll(homedir(), "~");
  // Longer than any run of one inside it; a run of three does not close a single one.
  const fence = /(?<!`)`(?!`)/.test(text) ? "``" : "`";
  return `${fence}${text}${fence}`;
};
/** Plain text in Markdown: nothing in a description is read as markup. */
const prose = (text: string): string =>
  text.replaceAll("\n", " ").replace(/`{3}|`[^`]*`|[\\*_<>[\]]/g, (found) => {
    if (found === "```") return "\\`\\`\\`";
    return found.length > 1 ? found : `\\${found}`;
  });

const range = (s: SettingDefinition): string => {
  if (s.options !== undefined) return `; one of ${s.options.map(code).join(", ")}`;
  if (s.min !== undefined && s.max !== undefined) return `; ${s.min} to ${s.max}`;
  return "";
};

const reach = (s: SettingDefinition): string =>
  s.scopes.includes("project") ? "" : "; not in project files";

function reference(): string {
  const listed = SETTINGS.definitions.filter((s) => s.internal !== true);
  const out = [
    "# Settings reference",
    "",
    "Generated from the settings registry; do not edit. After changing a setting, run",
    "`node_modules/.bin/vitest run -c apps/sypi/vitest.config.ts tests/unit/sypi/config/settings-reference.test.ts -u`.",
    "See [configuration](configuration.md) for the files and layers. A key `group.name` is the key",
    "`name` in the table `[group]`.",
  ];
  const section = (
    title: string,
    rows: SettingDefinition[],
    line: (s: SettingDefinition) => string,
  ) => {
    out.push("", `## ${title}`);
    const groups = new Map<string, SettingDefinition[]>();
    for (const s of rows) {
      const name = `${s.ui.tab}: ${s.ui.group}`;
      const group = groups.get(name);
      if (group === undefined) groups.set(name, [s]);
      else group.push(s);
    }
    for (const [group, settings] of groups) out.push("", `### ${group}`, "", ...settings.map(line));
  };
  section(
    "Behaviour",
    listed.filter((s) => !wording(s)),
    (s) =>
      `- \`${s.id}\` (${s.type}, default ${code(s.default)}${range(s)}${reach(s)}): ${prose(s.description)}`,
  );
  section(
    "Wording",
    listed.filter(wording),
    (s) => `- \`${s.id}\` (default ${code(s.default)}${reach(s)}): ${prose(s.ui.label)}`,
  );
  return `${out.join("\n")}\n`;
}

it("docs/settings.md lists every setting as the registry has it", async () => {
  await expect(reference()).toMatchFileSnapshot("../../../../docs/settings.md");
});
