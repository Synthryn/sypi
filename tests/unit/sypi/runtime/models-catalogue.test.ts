import { expect, it } from "vitest";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { defaultOnlyProviders } from "../../../../apps/sypi/src/features/models/catalog-hint.ts";
import { badgesOf, visibleModels } from "../../../../apps/sypi/src/features/models/model.ts";
import { entryOf } from "../../../../apps/sypi/src/runtime/models-catalogue.ts";
import type {
  ProviderAccountStatus,
  ProviderModelSummary,
} from "../../../../packages/protocol/src/provider-auth-contract.ts";

const models = defaultConfig("/nonexistent-home").models;
const icons = { bolt: "⚡", eye: "👁" };
const account = (provider: string): ProviderAccountStatus => ({
  id: `${provider}-main`,
  provider,
  accountId: "main",
  model: "",
  billing: "API billing",
});
const summary = (id: string, extra: Partial<ProviderModelSummary> = {}): ProviderModelSummary => ({
  id,
  name: id,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  reasoning: null,
  pricing: null,
  ...extra,
});

it("keeps the release date, deprecation and unlisted mark the picker orders, badges and explains by", () => {
  const groq = account("groq");
  const listed = [
    summary("old", { releaseDate: "2024-01-01" }),
    summary("retired", { releaseDate: "2023-01-01", deprecated: true }),
    summary("new", { releaseDate: "2025-06-01" }),
  ].map((model) => entryOf(groq, model, []));
  const solo = entryOf(account("solo"), summary("solo-default", { unlisted: true }), []);
  const all = [...listed, solo];

  expect(
    visibleModels({ ok: true, models: all, current: undefined, failures: [] }, models).map(
      (entry) => entry.model,
    ),
  ).toEqual(["new", "old", "retired", "solo-default"]);
  const badges = (model: string) =>
    badgesOf(
      all.find((entry) => entry.model === model) ?? solo,
      models,
      { current: false, favourite: false },
      icons,
    );
  expect(badges("retired")).toContain(models.deprecatedBadge);
  expect(badges("old")).not.toContain(models.deprecatedBadge);
  expect(defaultOnlyProviders(all)).toEqual(["solo"]);
});

it("says a model's images, tools, window and intelligence, and nothing the provider left unsaid", () => {
  const entry = (extra: Partial<ProviderModelSummary>) =>
    entryOf(account("p"), summary("m", extra), []);
  const full = entry({
    contextWindow: 1_000_000,
    tools: true,
    vision: true,
    reasoning: { efforts: ["low", "max", "high"], thinking: [] },
  });
  const badges = (subject: typeof full, config: typeof models) =>
    badgesOf(subject, config, { current: false, favourite: false }, icons).join(
      config.badgeSeparator,
    );
  const capable = badges(full, models);
  expect(capable).toContain("1M context");
  expect(capable).toContain("vision, reasoning, tools");
  expect(capable).not.toContain("intelligence");
  // The intelligence badge is off by default and said once it has a text.
  const said = { ...models, intelligenceBadge: "intelligence {level}" };
  expect(badges(full, said)).toContain("vision, reasoning, intelligence max, tools");
  expect(
    badgesOf(
      entry({ contextWindow: 200_000, reasoning: { efforts: [], thinking: ["on", "off"] } }),
      said,
      { current: false, favourite: false },
      icons,
    ).join(models.badgeSeparator),
  ).toContain("200k context · reasoning, intelligence thinking");
  const unknown = badgesOf(entry({}), models, { current: false, favourite: false }, icons);
  expect(unknown.join("")).not.toMatch(/context|vision|tools|intelligence|reasoning/u);
});
