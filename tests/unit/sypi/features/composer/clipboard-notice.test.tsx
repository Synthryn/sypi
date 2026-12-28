import { afterEach, describe, expect, it } from "vitest";
import { receiveSink } from "../../../../../apps/sypi/src/features/images/receive.ts";
import { COMPOSER_PASTE_IMAGE } from "../../../../../apps/sypi/src/features/composer/use-paste-image.ts";
import { eventually } from "../../../../helpers/eventually.ts";
import { mount } from "./harness.tsx";

afterEach(() => {
  receiveSink.current = undefined;
});

describe("a clipboard read that fails", () => {
  for (const [code, said] of [
    ["SYTUI_CLIPBOARD_DENIED", "refused"],
    ["SYTUI_CLIPBOARD_TIMEOUT", "did not answer"],
  ] as const) {
    it(`says "${said}" and keeps saying it`, async () => {
      receiveSink.current = () => Promise.resolve({ ok: false, code, message: code });
      const m = await mount({ toasts: { durationMs: 1 } }, { images: {}, columns: 140 });
      try {
        await m.actions.run(COMPOSER_PASTE_IMAGE);
        await eventually(() => expect(m.view.frame()).toContain(said));
        // test-lint-allow no-real-sleep: the notice must outlast its 1 ms timer, and staying gives no event
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(m.view.frame()).toContain(said);
        expect(m.view.frame()).not.toContain("No image on the clipboard");
      } finally {
        await m.view.unmount();
      }
    });
  }
});
