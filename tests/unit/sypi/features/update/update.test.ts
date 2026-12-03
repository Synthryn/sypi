import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { updateDefinitions } from "../../../../../apps/sypi/src/config/domains/update.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { updateFeature } from "../../../../../apps/sypi/src/features/update/index.ts";
import { createToastHub } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";

const NOW = 10 * 24 * 3600 * 1000;

function setup(options: {
  readonly installed: string;
  readonly tags?: readonly string[];
  readonly check?: boolean;
  readonly offline?: boolean;
  readonly channel?: "stable" | "beta";
  readonly changelog?: "off" | "once";
  readonly seed?: Record<string, unknown>;
}) {
  const settings = new Settings({
    registry: SETTINGS,
    home: mkdtempSync(join(tmpdir(), "sypi-update-")),
  });
  for (const [id, value] of Object.entries(options.seed ?? {}))
    expect(settings.set(SETTINGS.get(id) as never, value as never, "global").ok).toBe(true);
  const app = createStore({}) as never;
  const toasts = createToastHub(
    app,
    () => ({ enabled: true, max: 10, stickyErrors: false }) as never,
  );
  const fetchTags = vi.fn<() => Promise<Response>>(() =>
    Promise.resolve(Response.json((options.tags ?? []).map((name) => ({ name })))),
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
      channel: options.channel ?? "stable",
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
      tags: ["v0.5.0", "v0.5.1", "v0.6.0-beta.20260816.6a00fcae"],
    });
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    expect(shown()[0]).toContain("v0.5.1");
    expect(shown()[0]).toContain("pnpm run build");
    expect(settings.get(updateDefinitions.lastCheck)).toBe(NOW);
    stop();

    // A second start the same day makes no request (the control above did).
    const again = setup({
      installed: "0.5.0",
      tags: ["v0.5.1"],
      seed: { "update.lastCheck": NOW - 1000 },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(again.fetchTags).not.toHaveBeenCalled();
    expect(again.shown()).toEqual([]);
    expect(fetchTags).toHaveBeenCalledTimes(1);
  });

  it("offers a beta build only on the beta channel", async () => {
    const stable = setup({ installed: "0.5.0", tags: ["v0.6.0-beta.20260816.6a00fcae"] });
    await vi.waitFor(() => expect(stable.fetchTags).toHaveBeenCalled());
    expect(stable.shown()).toEqual([]);
    const beta = setup({
      installed: "0.5.0",
      channel: "beta",
      tags: ["v0.6.0-beta.20260816.6a00fcae"],
    });
    await vi.waitFor(() => expect(beta.shown()).toHaveLength(1));
  });

  it("makes no request when opted out", async () => {
    const off = setup({ installed: "0.5.0", check: false, tags: ["v9.0.0"] });
    await new Promise((r) => setTimeout(r, 30));
    expect(off.fetchTags).not.toHaveBeenCalled();
  });

  it("makes no request in offline mode, and does online", async () => {
    const offline = setup({ installed: "0.5.0", offline: true, tags: ["v9.0.0"] });
    await new Promise((r) => setTimeout(r, 30));
    expect(offline.fetchTags).not.toHaveBeenCalled();
    const online = setup({ installed: "0.5.0", tags: ["v9.0.0"] });
    await vi.waitFor(() => expect(online.fetchTags).toHaveBeenCalled());
  });

  it("stays silent when the server cannot be reached", async () => {
    const failing = setup({ installed: "0.5.0" });
    failing.fetchTags.mockRejectedValueOnce(new Error("offline"));
    await new Promise((r) => setTimeout(r, 30));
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
    await vi.waitFor(() => expect(first.shown()).toHaveLength(1));
    expect(first.shown()[0]).toContain("releases/tag/v0.6.0");
    expect(first.settings.get(updateDefinitions.lastVersion)).toBe("0.6.0");

    const same = setup({
      installed: "0.6.0",
      check: false,
      seed: { "startup.lastVersion": "0.6.0" },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(same.shown()).toEqual([]);
  });

  it("only records the version when off or on a first run", async () => {
    const off = setup({
      installed: "0.6.0",
      check: false,
      changelog: "off",
      seed: { "startup.lastVersion": "0.5.0" },
    });
    await vi.waitFor(() => expect(off.settings.get(updateDefinitions.lastVersion)).toBe("0.6.0"));
    expect(off.shown()).toEqual([]);
    const fresh = setup({ installed: "0.6.0", check: false });
    await vi.waitFor(() => expect(fresh.settings.get(updateDefinitions.lastVersion)).toBe("0.6.0"));
    expect(fresh.shown()).toEqual([]);
  });
});
