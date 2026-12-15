import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const CLOCK: ExtensionDetails = {
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  description: "Shows the time",
  permissions: { mode: "required", capabilities: [] },
  program: "node dist/main.js",
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

const REMAINING = "removal is incomplete: queued-work:retained command";
const REFUSED = "clock is not fully removed; remove it again, then review the replacement";

/**
 * A runtime whose removal of Clock stops part way: the package stays, reporting what remains,
 * and its replacement is refused until it is removed again. No change is announced, so only
 * a read the manager makes itself shows the incomplete removal.
 */
function stuckRemoval() {
  const base = inMemoryExtensions({ "/ext/clock": CLOCK });
  let stuck = false;
  const source: ExtensionsSource = {
    ...base,
    async list() {
      const listing = await base.list();
      if (!listing.ok || !stuck) return listing;
      return { ...listing, installed: [{ ...CLOCK, enabled: true, problem: REMAINING }] };
    },
    remove() {
      stuck = true;
      return Promise.resolve({ ok: false, reason: REMAINING });
    },
    review(target) {
      return stuck ? Promise.resolve({ ok: false, reason: REFUSED }) : base.review(target);
    },
  };
  return source;
}

async function mount(source: ExtensionsSource) {
  const m = await mountFeature(extensionsFeature({ source }), ["palette"], {
    settings: {
      progress: { reduceMotion: true },
      extensionOps: { pollMs: 0 },
      extensions: { confirmRemove: false },
    },
    columns: 110,
    rows: 50,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  return m;
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

describe("a removal that stops part way", () => {
  it("keeps the package on screen with what remains, and says why a reinstall is refused", async () => {
    const m = await mount(stuckRemoval());
    await press(m, /^Install from path…$/u);
    await m.view.user.keyboard("/ext/clock");
    await m.settle();
    await press(m, /^Review$/u);
    await press(m, /^Install and enable$/u);
    await press(m, /^Uninstall$/u);
    const frame = m.view.frame().replace(/\s+/gu, " ");
    expect(frame).not.toContain("No plugins installed.");
    // Said twice: once as the refusal, once on the package that is still there.
    expect(frame.split(REMAINING)).toHaveLength(3);
    // Installing it again is refused in words that say what to do.
    await m.view.user.press(m.view.getByText(/Plugin folder path/u));
    await m.settle();
    await m.view.user.keyboard("/ext/clock");
    await m.settle();
    await press(m, /^Review$/u);
    const refused = m.view.frame().replace(/\s+/gu, " ");
    expect(refused).toContain(REFUSED);
    expect(refused).toContain("queued-work:retained command");
  });
});
