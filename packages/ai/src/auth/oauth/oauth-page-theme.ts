/**
 * The palette for the page an OAuth callback lands on.
 *
 * This page renders in a browser, not a terminal, so no terminal theme reaches
 * it and it carries its own. Everything it needs is here: the page declares
 * these as custom properties and names them from there, so the markup states no
 * colour of its own.
 */
export const OAUTH_PAGE_THEME = {
  text: "#fafafa",
  textDim: "#a1a1aa",
  pageBg: "#09090b",
  /** The mark sits a shade above body text, so it is its own value. */
  mark: "#fff",
} as const;
