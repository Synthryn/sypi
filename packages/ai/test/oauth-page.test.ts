import { describe, expect, it } from "vitest";
import { oauthErrorHtml, oauthSuccessHtml } from "../src/auth/oauth/oauth-page.ts";
import { OAUTH_PAGE_THEME } from "../src/auth/oauth/oauth-page-theme.ts";

describe("the OAuth callback page", () => {
  it("states its palette once and names it from there", () => {
    const html = oauthSuccessHtml("You can close this window.");

    for (const [property, value] of [
      ["--text", OAUTH_PAGE_THEME.text],
      ["--text-dim", OAUTH_PAGE_THEME.textDim],
      ["--page-bg", OAUTH_PAGE_THEME.pageBg],
    ] as const) {
      expect(html).toContain(`${property}: ${value};`);
    }

    // Every rule reaches a colour through a custom property, so the palette
    // above is the only place the page's colours are written.
    const declarations = html.matchAll(/(?:^|[\s;{])(?:background|color)\s*:\s*([^;]+);/gu);
    for (const [, value] of declarations) {
      expect(value?.trim()).toMatch(/^var\(--/u);
    }
  });

  it("draws the mark in the palette's mark colour", () => {
    const html = oauthErrorHtml("Something went wrong.");
    expect(html).toContain(`<svg`);
    expect(html).toContain(`fill="${OAUTH_PAGE_THEME.mark}"`);
    // The paths inherit that fill rather than repeating it.
    expect(html.match(/fill="/gu)).toHaveLength(1);
  });

  it("escapes the message it is handed", () => {
    expect(oauthSuccessHtml("<script>alert(1)</script>")).not.toContain("<script>alert");
  });
});
