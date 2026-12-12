import { expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";

/** Words the settings page must not show: the UI says Permissions and Hotkeys. */
const RETIRED = [/\bgrants?\b/iu, /\binterface keys\b/iu];

it("no setting's tab, group, label, description or text default says grant or Interface keys", () => {
  const shown = SETTINGS.definitions.flatMap((d) => {
    const texts = [d.ui.tab, d.ui.group, d.ui.label, d.description];
    // A comma-separated default is a list of ids, a config contract rather than words on screen.
    if (typeof d.default === "string" && !/^[a-z0-9-]+(,[a-z0-9-]+)+$/u.test(d.default))
      texts.push(d.default);
    return texts
      .filter((text) => RETIRED.some((word) => word.test(text)))
      .map((text) => `${d.id}: ${text}`);
  });
  expect(shown).toEqual([]);
});
