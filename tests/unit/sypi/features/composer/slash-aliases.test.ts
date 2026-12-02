import { expect, it } from "vitest";
import { defaultCatalog } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { defaultConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { slashCandidates } from "../../../../../apps/sypi/src/features/composer/providers.ts";

const config = defaultConfig("/tmp/home");
const rows = (query: string) =>
  slashCandidates(defaultCatalog(config).actions, query, config.composer);

it("typing an alias lists the command under the name that was typed, with its other names", () => {
  const [row] = rows("exi");
  expect(row?.label).toBe("/exit");
  expect(row?.aliases).toEqual(["/quit", "/q"]);
  expect(row?.replacement).toBe("/exit ");
});

it("typing the canonical name leads with it", () => {
  expect(rows("quit")[0]?.label).toBe("/quit");
});
