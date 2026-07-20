/**
 * jardopi-versiondrift tests — deterministic, no network, no LLM.
 *
 * Capabilities are probed off hand-rolled fake `pi` objects so present/missing
 * are controlled exactly; the version reader is injected. The end-to-end drift
 * runs through the harness's `ctx` (for `notify` capture) with state in its temp
 * `PI_CODING_AGENT_DIR`, never the real `~/.pi`.
 */
import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { resetStateCache } from "../../core/index.ts";
import { createHarness, type ExecResult, type Harness } from "../../test/harness.ts";
import versiondriftExtension from "./index.ts";
import { decideDrift, driftStatePath, type DriftState, runDrift } from "./drift.ts";
import {
  EXPECTED_CAPABILITIES,
  fingerprint,
  type HostProbe,
  makeProbe,
  probeCapabilities,
  readPiVersion,
} from "./probe.ts";

/** A fake host exposing exactly `caps` (functions; `events` as an object). */
function fakePi(caps: readonly string[]): ExtensionAPI {
  const surface: Record<string, unknown> = {};
  for (const cap of caps) surface[cap] = cap === "events" ? {} : (): void => {};
  return surface as unknown as ExtensionAPI;
}

/** A host with every expected capability present. */
function fullPi(): ExtensionAPI {
  return fakePi(EXPECTED_CAPABILITIES);
}

/** A host with every expected capability except `omit`. */
function piWithout(omit: string): ExtensionAPI {
  return fakePi(EXPECTED_CAPABILITIES.filter((cap) => cap !== omit));
}

/** A fake host whose `exec` returns a scripted result (or throws). */
function execPi(result: ExecResult | Error): ExtensionAPI {
  return {
    exec: (): Promise<ExecResult> =>
      result instanceof Error ? Promise.reject(result) : Promise.resolve(result),
  } as unknown as ExtensionAPI;
}

function exec(stdout: string, code = 0): ExecResult {
  return { stdout, stderr: "", code, killed: false };
}

/** A stored probe with the given version and full present set (nothing absent). */
function baselineState(piVersion: string): DriftState {
  const probe = makeProbe(piVersion, probeCapabilities(fullPi()));
  return { ...toStateShape(probe), seenAt: 0 };
}

function toStateShape(probe: HostProbe): Omit<DriftState, "seenAt"> {
  return {
    piVersion: probe.piVersion,
    present: [...probe.present],
    missing: [...probe.missing],
    fingerprint: probe.fingerprint,
  };
}

const version =
  (v: string): (() => Promise<string>) =>
  (): Promise<string> =>
    Promise.resolve(v);

describe("probeCapabilities", () => {
  it("reports every expected capability present on a full host", () => {
    const caps = probeCapabilities(fullPi());
    const probe = makeProbe("0.80.6", caps);
    expect(probe.missing).toEqual([]);
    expect(probe.present).toEqual([...EXPECTED_CAPABILITIES]);
  });

  it("flags an absent capability as the silent-undefined risk", () => {
    const probe = makeProbe("0.80.6", probeCapabilities(piWithout("setModel")));
    expect(probe.missing).toEqual(["setModel"]);
    expect(probe.present).not.toContain("setModel");
  });

  it("rejects a non-object `events` and a non-function method", () => {
    const surface = { ...fakeSurface(), events: 42, on: "nope" } as unknown as ExtensionAPI;
    const caps = probeCapabilities(surface);
    expect(caps.events).toBe(false);
    expect(caps.on).toBe(false);
  });

  it("treats a wholly-empty host as all-missing", () => {
    const probe = makeProbe("unknown", probeCapabilities(fakePi([])));
    expect(probe.present).toEqual([]);
    expect(probe.missing).toEqual([...EXPECTED_CAPABILITIES]);
  });
});

/** A plain object carrying every expected capability, for targeted overrides. */
function fakeSurface(): Record<string, unknown> {
  const surface: Record<string, unknown> = {};
  for (const cap of EXPECTED_CAPABILITIES) surface[cap] = cap === "events" ? {} : (): void => {};
  return surface;
}

describe("fingerprint", () => {
  it("is stable for the same version and present set", () => {
    expect(fingerprint("0.80.6", ["on", "exec"])).toBe(fingerprint("0.80.6", ["on", "exec"]));
  });

  it("changes when the version changes", () => {
    expect(fingerprint("0.80.6", ["on"])).not.toBe(fingerprint("0.80.7", ["on"]));
  });

  it("changes when the present set changes", () => {
    expect(fingerprint("0.80.6", ["on"])).not.toBe(fingerprint("0.80.6", ["on", "exec"]));
  });
});

describe("readPiVersion", () => {
  it("extracts a bare semver from `pi --version`", async () => {
    expect(await readPiVersion(execPi(exec("0.80.7\n")))).toBe("0.80.7");
  });

  it("extracts a semver embedded in a longer line, prerelease included", async () => {
    expect(await readPiVersion(execPi(exec("pi version 0.81.0-beta.1\n")))).toBe("0.81.0-beta.1");
  });

  it("returns 'unknown' on a non-zero exit", async () => {
    expect(await readPiVersion(execPi(exec("0.80.7", 1)))).toBe("unknown");
  });

  it("returns 'unknown' when the output has no version", async () => {
    expect(await readPiVersion(execPi(exec("no version here\n")))).toBe("unknown");
  });

  it("returns 'unknown' when exec rejects", async () => {
    expect(await readPiVersion(execPi(new Error("spawn ENOENT")))).toBe("unknown");
  });

  it("returns 'unknown' when the host has no exec at all", async () => {
    expect(await readPiVersion(fakePi([]))).toBe("unknown");
  });
});

describe("decideDrift", () => {
  const clean = (v: string): HostProbe => makeProbe(v, probeCapabilities(fullPi()));

  it("first run with a full host is a silent baseline", () => {
    const decision = decideDrift(undefined, clean("0.80.6"));
    expect(decision.changed).toBe(false);
    expect(decision.banner).toBeUndefined();
  });

  it("first run warns when a capability is already absent", () => {
    const decision = decideDrift(
      undefined,
      makeProbe("0.80.6", probeCapabilities(piWithout("setModel"))),
    );
    expect(decision.changed).toBe(true);
    expect(decision.level).toBe("warning");
    expect(decision.banner).toContain("absent (setModel)");
  });

  it("stays silent when the fingerprint is unchanged", () => {
    const decision = decideDrift(baselineState("0.80.6"), clean("0.80.6"));
    expect(decision.changed).toBe(false);
    expect(decision.banner).toBeUndefined();
  });

  it("banners a version bump at info level", () => {
    const decision = decideDrift(baselineState("0.80.6"), clean("0.80.7"));
    expect(decision.changed).toBe(true);
    expect(decision.level).toBe("info");
    expect(decision.banner).toContain("0.80.6 → 0.80.7");
  });

  it("warns at warning level when a capability disappears", () => {
    const previous = baselineState("0.80.7");
    const decision = decideDrift(
      previous,
      makeProbe("0.80.7", probeCapabilities(piWithout("setModel"))),
    );
    expect(decision.changed).toBe(true);
    expect(decision.level).toBe("warning");
    expect(decision.banner).toContain("absent (setModel)");
  });

  it("stays silent on an unknown<->real version flip when capabilities are unchanged", () => {
    // `pi` not always on PATH: `pi --version` alternates real<->"unknown" across
    // sessions. With an identical capability set that flip is PATH noise, not
    // drift — the fingerprint differs (it folds in the version) but no banner.
    const realToUnknown = decideDrift(baselineState("0.80.6"), clean("unknown"));
    expect(realToUnknown.changed).toBe(false);
    expect(realToUnknown.banner).toBeUndefined();

    const unknownToReal = decideDrift(
      { ...toStateShape(clean("unknown")), seenAt: 0 },
      clean("0.80.6"),
    );
    expect(unknownToReal.changed).toBe(false);
    expect(unknownToReal.banner).toBeUndefined();
  });

  it("still fires a real capability drift even when the version flips to unknown", () => {
    // The version reason is suppressed, but a genuinely-absent capability still
    // surfaces — the capability fingerprint drives real drift detection.
    const decision = decideDrift(
      baselineState("0.80.6"),
      makeProbe("unknown", probeCapabilities(piWithout("setModel"))),
    );
    expect(decision.changed).toBe(true);
    expect(decision.level).toBe("warning");
    expect(decision.banner).toContain("absent (setModel)");
    expect(decision.banner).not.toContain("→"); // no suppressed version line
  });

  it("notes a newly-available capability at info level", () => {
    // Previous host lacked setModel; the new host has it.
    const previous: DriftState = {
      ...toStateShape(makeProbe("0.80.7", probeCapabilities(piWithout("setModel")))),
      seenAt: 0,
    };
    const decision = decideDrift(previous, makeProbe("0.80.7", probeCapabilities(fullPi())));
    expect(decision.changed).toBe(true);
    expect(decision.level).toBe("info");
    expect(decision.banner).toContain("newly available: setModel");
  });
});

describe("runDrift — end to end", () => {
  let h: Harness;

  beforeEach(() => {
    resetStateCache();
    h = createHarness();
  });

  it("first run establishes the baseline silently and caches the probe", async () => {
    const decision = await runDrift(fullPi(), h.ctx, version("0.80.6"));
    expect(decision.changed).toBe(false);
    expect(h.notifications).toHaveLength(0);
    expect(existsSync(driftStatePath())).toBe(true);
  });

  it("reuses the cached probe within the same version — no second banner", async () => {
    await runDrift(fullPi(), h.ctx, version("0.80.6"));
    await runDrift(fullPi(), h.ctx, version("0.80.6"));
    expect(h.notifications).toHaveLength(0);
  });

  it("banners once when the Pi version changes, then goes quiet", async () => {
    await runDrift(fullPi(), h.ctx, version("0.80.6")); // baseline
    await runDrift(fullPi(), h.ctx, version("0.80.7")); // bump — one banner
    await runDrift(fullPi(), h.ctx, version("0.80.7")); // same — silent

    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]?.message).toContain("0.80.6 → 0.80.7");
    expect(h.notifications[0]?.level).toBe("info");
  });

  it("stays silent across an unknown<->real version flip (pi off PATH is noise)", async () => {
    await runDrift(fullPi(), h.ctx, version("0.80.6")); // baseline, pi on PATH
    await runDrift(fullPi(), h.ctx, version("unknown")); // pi off PATH — no banner
    await runDrift(fullPi(), h.ctx, version("0.80.6")); // back on PATH — no banner
    expect(h.notifications).toHaveLength(0);
  });

  it("warns when a capability vanishes across a run", async () => {
    await runDrift(fullPi(), h.ctx, version("0.80.7")); // baseline, full host
    const decision = await runDrift(piWithout("setModel"), h.ctx, version("0.80.7"));

    expect(decision.changed).toBe(true);
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]?.message).toContain("absent (setModel)");
    expect(h.notifications[0]?.level).toBe("warning");
  });
});

describe("session_start wiring", () => {
  it("runs the drift check once on session_start and caches the probe", async () => {
    resetStateCache();
    const h = createHarness();
    // The harness's own fake `pi` is the host under test; derive the expected
    // first-run decision from it so the assertion tracks the real surface.
    const expected = decideDrift(undefined, makeProbe("unknown", probeCapabilities(h.pi)));

    await h.load(versiondriftExtension);
    await h.emit("session_start", { type: "session_start" });

    expect(existsSync(driftStatePath())).toBe(true);
    expect(h.notifications.length).toBe(expected.changed ? 1 : 0);
  });
});
