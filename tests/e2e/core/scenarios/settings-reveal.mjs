// Settings opened at one setting (from the palette) shows that row whole, with no key pressed after.
import { expect } from "../lib/expect.mjs";

const CTRL_K = "\x0b";
const ID = "models.fallbackChains";
/** Whitespace-collapsed text: a description wraps at a narrow width. */
const squash = (text) => text.replace(/\s+/gu, " ").trim();

/** The screen text inside `bounds`, line by line. */
function textIn(screen, { col, row, width, height }) {
  return screen.text
    .slice(row, row + height)
    .map((line) => [...line].slice(col, col + width).join(""));
}

export default [
  {
    id: "settings.reveal-fallback-chains",
    area: "settings",
    title:
      "At 45 columns Settings opened at Models / Role and model fallbacks settles with the whole row on screen",
    timeoutMs: 90000,
    async run(t) {
      const app = t.launch();
      await app.waitFor("Message SyPi", { timeoutMs: 30000 });
      await app.expectFocused("composer-input");
      await app.resize(45, 60);
      await app.expectStable(undefined, { ms: 500 });
      await t.step("the palette opens Settings at the setting", async () => {
        await app.press(CTRL_K);
        await app.waitFor("Command palette");
        await app.type("@settings role and model fallbacks");
        await app.waitFor("Role and model fallbacks", { timeoutMs: 8000 });
        await app.press("Enter");
        await app.waitFor("Search settings", { timeoutMs: 8000 });
      });
      await t.step("the settled frame holds the selected row whole", async () => {
        // The footer names the selected setting.
        await app.waitFor((s) => squash(s.text.join(" ")).includes(`${ID} |`), { timeoutMs: 8000 });
        await app.expectStable(undefined, { ms: 800 });
        const node = app.inspectFrame()?.nodes.find((n) => n.testId === `settings-row-${ID}`);
        expect(node?.bounds, `settings-row-${ID} is not on screen`);
        // Bounds are clipped to what is shown, so the row is whole only when its first line (the
        // label) and its last (the description's end) both fall inside them.
        const shown = squash(textIn(await app.screen(), node.bounds).join(" "));
        expect(
          shown.includes("Role and model fallbacks") &&
            shown.includes("Chains used instead") &&
            shown.endsWith("{ credential, model } runtime references."),
          `the row is cut off; its visible part reads:\n${shown}`,
        );
      });
    },
  },
];
