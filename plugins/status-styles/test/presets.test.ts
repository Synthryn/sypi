import { expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { declarations } from "../src/declarations.ts";
import { PRESETS, patchToml, preview } from "../src/presets.ts";

const preset = (id: string) => {
  const found = PRESETS.find((item) => item.id === id);
  if (!found) throw new Error(id);
  return found;
};

it("preview draws placeholders for built-ins and live text for this package's segments", () => {
  const text = preview(preset("developer"), {
    git: "⎇ main",
    model: "sonnet-5-5",
    cost: "",
  });
  expect(text).toBe("runtime  ·  ~/project  ·  ⎇ main   ›››   ctx 12%  ·  sonnet-5-5  ·  idle");
  expect(preview(preset("minimal"), { git: "⎇ main" })).toContain("runtime  ·  ~/project");
  expect(preview(preset("minimal"), { git: "⎇ main" })).not.toContain("main");
});

it("powerline uses chips and an arrow separator; battery is only in Full", () => {
  expect(preset("powerline").chips).toBe(true);
  expect(preset("powerline").separator).toContain("\ue0b0");
  expect(
    PRESETS.filter((item) => item.segments.includes("battery")).map((item) => item.id),
  ).toEqual(["full"]);
});

it("patching creates the table, or replaces only its own keys", () => {
  const fresh = patchToml(null, preset("minimal"));
  expect(fresh).toBe(
    '[statusline]\nleft = "runtime,workspace"\nright = "run"\nseparator = "  ·  "\nchips = false\n',
  );
  const existing =
    '# settings\n[theme]\nname = "paper"\n\n[statusline]\nleft = "x"\nunlisted = "hidden"\n\n[other]\na = 1\n';
  const out = patchToml(existing, preset("developer"));
  expect(out).toContain('[theme]\nname = "paper"');
  expect(out).toContain('left = "runtime,workspace,status-styles.git"');
  expect(out).toContain('unlisted = "hidden"');
  expect(out).toContain("chips = false\n\n[other]\na = 1");
  expect(out.match(/^left =/gmu)).toHaveLength(1);
  expect(patchToml(out, preset("developer"))).toBe(out);
});

it("patching appends a table to a file without one", () => {
  const out = patchToml('[theme]\nname = "x"\n', preset("minimal"));
  expect(out.startsWith('[theme]\nname = "x"\n\n[statusline]\n')).toBe(true);
});

it("registers only what the reviewed manifest declares, or the host refuses the package", () => {
  const commands = declarations.flatMap((item) => (item.kind === "command" ? [item] : []));
  expect(commands.map((item) => [item.contributionId, item.name, item.description])).toEqual(
    manifest.commands.map((item) => [item.id, item.name, item.description]),
  );
  const views = declarations.flatMap((item) =>
    item.kind === "view" ? [item.placement.surface] : [],
  );
  expect(views.every((surface) => manifest.ui.surfaces.includes(surface))).toBe(true);
  const phases = declarations.flatMap((item) => ("phase" in item ? [item.phase] : []));
  expect(phases.every((phase) => manifest.hooks.some((hook) => hook.event === phase))).toBe(true);
});

it("gives every contribution its own id (a segment named like the hook froze the package out)", () => {
  const ids = declarations.map((item) => item.contributionId);
  expect(new Set(ids).size).toBe(ids.length);
});
