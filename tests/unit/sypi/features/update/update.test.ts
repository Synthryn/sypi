import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { updateDefinitions } from "../../../../../apps/sypi/src/config/domains/update.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { updateFeature } from "../../../../../apps/sypi/src/features/update/index.ts";
import { createToastHub } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const NOW = 10 * 24 * 3600 * 1000;

// The check starts from a timer; faking it lets "nothing happened" be asserted after it has run.
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
/** The check starts from a faked timer and finishes on real promises and files. */
const soon = (check: () => void) =>
  eventually(async () => {
    await vi.advanceTimersByTimeAsync(50);
    check();
  });
const homes: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function setup(options: {
  readonly installed: string;
  readonly tags?: Readonly<Record<string, string>>;
  readonly check?: boolean;
  readonly offline?: boolean;
  readonly changelog?: "off" | "once";
  readonly seed?: Record<string, unknown>;
}) {
  const home = mkdtempSync(join(tmpdir(), "sypi-update-"));
  homes.push(home);
  const settings = new Settings({ registry: SETTINGS, home });
  for (const [id, value] of Object.entries(options.seed ?? {}))
    expect(settings.set(SETTINGS.get(id) as never, value as never, "global").ok).toBe(true);
  const app = createStore({}) as never;
  const toasts = createToastHub(
    app,
    () => ({ enabled: true, max: 10, stickyErrors: false }) as never,
  );
  const fetchTags = vi.fn<() => Promise<Response>>(() =>
    Promise.resolve(Response.json(options.tags ?? {})),
  );
  const feature = updateFeature({
    settings,
    version: options.installed,
    fetch: fetchTags,
    now: () => NOW,
    delayMs: 0,
  });
  const config = createStore({
    update: {
      check: options.check ?? true,
      changelog: options.changelog ?? "once",
    },
    privacy: { offline: options.offline ?? false },
  });
  const stop = feature.install({ app, config } as never);
  const shown = () => toasts.hub.queue.visibleToasts.map((t) => t.content.text);
  return { settings, fetchTags, stop, shown, toasts };
}

describe("update toast", () => {
  it("names the newer version and the command, then waits a day", async () => {
    const { settings, fetchTags, shown, stop } = setup({
      installed: "0.5.0",
      tags: { latest: "0.5.1", next: "0.5.1-next.20261221" },
    });
    await soon(() => expect(shown()).toHaveLength(1));
    expect(shown()[0]).toContain("0.5.1 (you have");
    expect(shown()[0]).toContain("pnpm run build");
    expect(settings.get(updateDefinitions.lastCheck)).toBe(NOW);
    stop();

    // A second start the same day makes no request (the control above did).
    const again = setup({
      installed: "0.5.0",
      tags: { latest: "0.5.1" },
      seed: { "update.lastCheck": NOW - 1000 },
    });
    await vi.runOnlyPendingTimersAsync();
    expect(again.fetchTags).not.toHaveBeenCalled();
    expect(again.shown()).toEqual([]);
    expect(fetchTags).toHaveBeenCalledTimes(1);
  });

  it("offers the next tag only to a nightly", async () => {
    const tags = { latest: "0.5.0", next: "0.5.1-next.20261221" };
    const release = setup({ installed: "0.5.0", tags });
    await soon(() => expect(release.fetchTags).toHaveBeenCalled());
    expect(release.shown()).toEqual([]);
    const nightly = setup({ installed: "0.5.1-next.20261220", tags });
    await soon(() => expect(nightly.shown()).toHaveLength(1));
  });

  it("makes no request when opted out", async () => {
    const off = setup({ installed: "0.5.0", check: false, tags: { latest: "9.0.0" } });
    await vi.runOnlyPendingTimersAsync();
    expect(off.fetchTags).not.toHaveBeenCalled();
  });

  it("makes no request in offline mode, and does online", async () => {
    const offline = setup({ installed: "0.5.0", offline: true, tags: { latest: "9.0.0" } });
    await vi.runOnlyPendingTimersAsync();
    expect(offline.fetchTags).not.toHaveBeenCalled();
    const online = setup({ installed: "0.5.0", tags: { latest: "9.0.0" } });
    await soon(() => expect(online.fetchTags).toHaveBeenCalled());
  });

  it("stays silent when the server cannot be reached", async () => {
    const failing = setup({ installed: "0.5.0" });
    failing.fetchTags.mockRejectedValueOnce(new Error("offline"));
    await vi.runOnlyPendingTimersAsync();
    expect(failing.fetchTags).toHaveBeenCalled();
    expect(failing.shown()).toEqual([]);
  });
});

describe("release notes toast", () => {
  it("shows once after the version changed and not again", async () => {
    const first = setup({
      installed: "0.6.0",
      check: false,
      seed: { "startup.lastVersion": "0.5.0" },
    });
    await soon(() => expect(first.shown()).toHaveLength(1));
    expect(first.shown()[0]).toContain("releases/tag/v0.6.0");
    expect(first.settings.get(updateDefinitions.lastVersion)).toBe("0.6.0");

    const same = setup({
      installed: "0.6.0",
      check: false,
      seed: { "startup.lastVersion": "0.6.0" },
    });
    await vi.runOnlyPendingTimersAsync();
    expect(same.shown()).toEqual([]);
  });

  it("only records the version when off or on a first run", async () => {
    const off = setup({
      installed: "0.6.0",
      check: false,
      changelog: "off",
      seed: { "startup.lastVersion": "0.5.0" },
    });
    await soon(() => expect(off.settings.get(updateDefinitions.lastVersion)).toBe("0.6.0"));
    expect(off.shown()).toEqual([]);
    const fresh = setup({ installed: "0.6.0", check: false });
    await soon(() => expect(fresh.settings.get(updateDefinitions.lastVersion)).toBe("0.6.0"));
    expect(fresh.shown()).toEqual([]);
  });
});
