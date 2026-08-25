/**
 * Colours that identify rather than style.
 *
 * A theme answers a role: what "error" or "border" should look like here. These
 * answer nothing - they are the mark itself, and a theme that recoloured them
 * would be showing something else rather than showing the same thing themed.
 * They live in the theme layer because that is where a colour lives, but they
 * are deliberately not roles.
 */

/**
 * The organisation's published brand values, the same set the theme package
 * carries as data. A terminal theme is derived from these, never painted with
 * them; the logo is the one place that shows them as they are.
 */
export const BRAND = {
  ground: "#1B1840",
  violet: "#4A4499",
  violetLift: "#8783C9",
  terracotta: "#E8623D",
  paper: "#F7F5F0",
} as const;
