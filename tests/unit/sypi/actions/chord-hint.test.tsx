import { afterEach, describe, expect, it, vi } from "vitest";
import { ChordHint, noteKey } from "../../../../apps/sypi/src/actions/chord-hint.tsx";
import { buildKeymap } from "../../../../apps/sypi/src/actions/keymap.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { mountKit } from "../ui/testing.tsx";

describe("key sequences", () => {
  let mounted: Awaited<ReturnType<typeof mountKit>> | undefined;
  afterEach(() => mounted?.view.unmount());

  it("wait as long as keys.chordTimeoutMs says, 0 for the next key", () => {
    expect(buildKeymap(testConfig()).timeoutMs).toBe(1000);
    expect(buildKeymap(testConfig({ keys: { chordTimeoutMs: 0 } })).timeoutMs).toBe(0);
  });

  it("shows the keys pressed while one waits, and drops them when it stops", async () => {
    let waiting = true;
    const pending = () => waiting;
    mounted = await mountKit(<ChordHint pending={pending} />);
    noteKey({ key: "x", modifiers: ["ctrl"] });
    await mounted.view.findByText(/ctrl\+x … waiting/u);
    waiting = false;
    await vi.waitFor(() => expect(mounted?.view.queryByText(/waiting/u)).toBeNull());
  });
});
