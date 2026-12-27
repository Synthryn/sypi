import { describe, expect, it } from "vitest";
import { applyIconPack } from "../../../../../apps/sypi/src/theme/icons/apply.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import type { Theme } from "../../../../../apps/sypi/src/theme/tokens.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

const theme = buildCatalog(builtinThemes()).themes[0] as Theme;

const drawn = (env: NodeJS.ProcessEnv, settings: Record<string, unknown> = {}) =>
  applyIconPack(theme, testConfig({ appearance: settings }), [], env).theme.icons;

describe.skipIf(process.platform === "win32")("the icon tier nobody chose", () => {
  it("is unicode in a UTF-8 locale, with no Nerd Font glyph", () => {
    const icons = drawn({ LANG: "en_GB.UTF-8" });
    expect(icons).toEqual(theme.icons);
    expect(Object.values(icons).join("")).not.toMatch(/[\ue000-\uf8ff]/u);
  });

  it.each([{}, { LANG: "C" }, { LANG: "en_US.UTF-8", LC_ALL: "POSIX" }])(
    "is ascii without UTF-8: %o",
    (env) => {
      expect(drawn(env).success).toBe("+");
      expect(Object.values(drawn(env)).join("")).toMatch(/^[\x20-\x7e]+$/u);
    },
  );

  it("gives way to a chosen pack", () => {
    expect(drawn({ LANG: "C" }, { icons: "unicode" })).toEqual(theme.icons);
    expect(drawn({ LANG: "en_US.UTF-8" }, { icons: "nerd-font" }).success).not.toBe(
      theme.icons.success,
    );
  });
});
