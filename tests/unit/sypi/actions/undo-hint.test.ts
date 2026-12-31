import { describe, expect, it, vi } from "vitest";
import { shippedCatalog } from "../../../../apps/sypi/src/actions/defaults.ts";
import { composerKey } from "../../../../apps/sypi/src/features/composer/preset-keys.ts";
import * as notice from "../../../../apps/sypi/src/state/notice.ts";
import * as select from "../../../../apps/sypi/src/state/selectors.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";

describe("Ctrl+Z over a draft", () => {
  it("is left to the text field and explained once", () => {
    const posted = vi.spyOn(notice, "postNotice").mockImplementation(() => {});
    vi.spyOn(select, "selectDraft").mockReturnValue("half a sentence");
    const config = testConfig();
    const view = {
      context: { client: { get: () => ({}) }, app: { get: () => ({}) } } as never,
      sessionId: "s",
      running: false,
      catalog: shippedCatalog(config, config.actions),
      config,
    };
    const ctrlZ = { key: "z", shortcutKey: "z", modifiers: ["ctrl"] };
    expect(composerKey(ctrlZ, view)).toBeUndefined();
    expect(composerKey(ctrlZ, view)).toBeUndefined();
    expect(posted.mock.calls.map(([, text]) => text)).toEqual([
      "Ctrl+Z undid. It stops SyPi only while the message box is empty.",
    ]);
    vi.restoreAllMocks();
  });
});
