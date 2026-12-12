import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { DEFAULTS, configuration } from "../src/config.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});

type Field = {
  id: string;
  kind: string;
  default: unknown;
  min?: number;
  max?: number;
  choices?: string[];
};
const fields = manifest.settings as Field[];
const defaults = DEFAULTS as unknown as Record<string, unknown>;

it.each(fields.map((field) => [field.id, field] as const))(
  "setting %s has the default the configuration uses and is accepted",
  (id, field) => {
    expect(field.default).toEqual(defaults[id]);
    expect(configuration({ [id]: field.default })[id as keyof typeof DEFAULTS]).toEqual(
      field.default,
    );
  },
);

it.each(
  fields.filter((field) => field.kind === "integer").map((field) => [field.id, field] as const),
)("integer setting %s has the bounds the configuration enforces", (id, field) => {
  const min = field.min as number;
  const max = field.max as number;
  expect(configuration({ [id]: min })).toBeDefined();
  expect(configuration({ [id]: max })).toBeDefined();
  expect(() => configuration({ [id]: min - 1 })).toThrow(id);
  expect(() => configuration({ [id]: max + 1 })).toThrow(id);
});

it.each(
  fields.filter((field) => field.kind === "choice").map((field) => [field.id, field] as const),
)("choice setting %s offers exactly the values the configuration accepts", (id, field) => {
  const choices = field.choices as string[];
  // A choice offers at least two values, or it is not a choice.
  expect(choices.length).toBeGreaterThanOrEqual(2);
  for (const choice of choices) expect(configuration({ [id]: choice })).toBeDefined();
  expect(() => configuration({ [id]: "no-such-choice" })).toThrow(id);
});
