import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../testing.tsx";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import {
  addressOfLink,
  linkAddresses,
} from "../../../../../apps/sypi/src/features/transcript/address-links.ts";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { addressesFeature } from "../../../../../apps/sypi/src/features/addresses/index.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const SAVED = "@session/abc123";
const asked: string[] = [];
const control = {
  readAddress: async (address: string) => {
    asked.push(address);
    return address === SAVED
      ? { ok: true as const, text: "first turn\nsecond turn" }
      : { ok: false as const, reason: `${address}: no such session` };
  },
} as RuntimeControl;

const both: Feature = {
  id: "transcript-and-addresses",
  install(context) {
    const stops = [transcriptFeature, addressesFeature({ control })].map((feature) =>
      feature.install(context),
    );
    return () => stops.forEach((stop) => stop?.());
  },
};

async function mount(text: string, settings: Record<string, Record<string, unknown>> = {}) {
  asked.length = 0;
  const t = await mountFeature(both, ["transcript", "palette"], {
    settings,
    columns: 100,
    rows: 30,
  });
  mounted = t;
  t.client.switchSession("s1");
  t.emit(
    { sessionId: "s1", seq: 1, type: "message.started", messageId: "a1", role: "assistant" },
    { sessionId: "s1", seq: 2, type: "block.delta", messageId: "a1", blockId: "b1", text },
  );
  await t.settle();
  return t;
}

describe("address links in replies", () => {
  it("a known address is a link that opens its text in a sheet, and Esc returns focus to the link", async () => {
    const t = await mount(`Earlier work is in ${SAVED} if you need it.`);
    const link = t.view.getByRole("link");
    await t.view.user.press(link);
    expect(asked).toEqual([SAVED]);
    expect(t.view.frame()).toContain("second turn");
    await t.view.user.keyboard("{Escape}");
    expect(t.view.frame()).not.toContain("second turn");
    // Focus came back to the link, so Enter follows it again.
    await t.view.user.keyboard("{Enter}");
    expect(asked).toEqual([SAVED, SAVED]);
    expect(t.view.frame()).toContain("second turn");
  });

  it("an address the runtime does not know shows why in the sheet", async () => {
    const t = await mount("See @session/other-profile.");
    await t.view.user.press(t.view.getByRole("link"));
    expect(asked).toEqual(["@session/other-profile"]);
    expect(t.view.frame()).toContain(
      "Can\u2019t show this: @session/other-profile: no such session",
    );
  });

  it("with the setting off the address stays plain text", async () => {
    const t = await mount(`Look at ${SAVED}.`, { addresses: { links: false } });
    expect(t.view.frame()).toContain(SAVED);
    expect(t.view.queryByRole("link")).toBeNull();
  });
});

describe("linkAddresses", () => {
  it("links known kinds and leaves everything else as it was", () => {
    const linked = linkAddresses("read @out/call_1:10-20, then @help.");
    expect(linked).toContain("[@out/call\\_1:10-20](sypi-address:");
    expect(linked).toContain("[@help](sypi-address:%40help).");
    for (const plain of [
      "mail me@session/x",
      "an @unknown/kind here",
      "a `@jobs/1` code span",
      "[@jobs/1](https://example.com)",
      "https://example.com/@jobs/1",
      "@./agents is a file",
    ])
      expect(linkAddresses(plain)).toBe(plain);
  });
});

describe("address link targets", () => {
  it("are in-app links, never an address a terminal could open", () => {
    const linked = linkAddresses("See @session/abc and https://example.com/@docs/x and `@jobs/1`.");
    expect(linked).toContain("[@session/abc](sypi-address:%40session%2Fabc)");
    expect(linked).toContain("https://example.com/@docs/x");
    expect(linked).not.toContain("sypi.invalid");
    expect(addressOfLink("sypi-address:%40session%2Fabc")).toBe("@session/abc");
    expect(addressOfLink("https://example.com/%40session")).toBeUndefined();
  });

  it("link a package kind only when the runtime listed it", () => {
    expect(linkAddresses("Open @notion/page-1.")).toBe("Open @notion/page-1.");
    expect(linkAddresses("Open @notion/page-1.", ["notion"])).toContain("(sypi-address:");
  });
});
