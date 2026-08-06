/**
 * Working Message Persistence Test
 *
 * Sets a custom working message and indicator on session start so you can
 * verify they survive across loader recreations (e.g. between agent turns).
 *
 * Usage:
 *   sypi --extension examples/extensions/working-message-test.ts
 *
 * Then send a few messages in interactive mode. The working message should
 * stay "Working... (custom)" with an accent dot indicator every time the
 * loader appears, not revert to the default gray "Working...".
 */

import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";

export default function (api: ExtensionAPI) {
  api.on("session_start", async (_event, ctx) => {
    const theme = ctx.ui.theme;
    ctx.ui.setWorkingMessage(theme.fg("accent", "Working... (custom)"));
    ctx.ui.setWorkingIndicator({ frames: [theme.fg("accent", "●")] });
  });
}
