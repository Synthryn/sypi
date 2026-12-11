import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installNetworkProxy } from "../../../../packages/runtime/src/network-proxy.ts";
import {
  networkStamp,
  recordRuntimeWorkspace,
} from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import type { ControlResult } from "../../../../apps/sypi/src/runtime/control.ts";
import {
  openCurrent,
  runtimeStaleness,
  staleNotice,
} from "../../../../apps/sypi/src/runtime/upgrade.ts";
import {
  adoptSession,
  CONNECTING_SESSION,
  postNoticeWhenOpen,
} from "../../../../apps/sypi/src/runtime/pending.ts";
import { transcriptFeature } from "../../../../apps/sypi/src/features/transcript/index.ts";
import { mountFeature } from "../features/testing.tsx";

const PROXY = "http://alice:s3cret@proxy.example:8080";
const ENTRY = process.argv[1] ?? "";
const dirs: string[] = [];
const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  installNetworkProxy("");
  for (const undo of unmounts.splice(0)) await undo();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A state directory where a runtime started with `proxy` in its environment recorded itself. */
function runtimeStartedWith(proxy: string): string {
  const state = mkdtempSync(join(tmpdir(), "sypi-proxy-state-"));
  dirs.push(state);
  vi.stubEnv("HTTPS_PROXY", proxy);
  recordRuntimeWorkspace(state, tmpdir());
  vi.unstubAllEnvs();
  return state;
}

/** Opens through `openCurrent` as the client does, against the runtime recorded in `state`. */
async function openAgainst(state: string, clientProxy: string, refuse?: string) {
  const events: string[] = [];
  const network = networkStamp("", { HTTPS_PROXY: clientProxy });
  let generation = 0;
  const result = await openCurrent({
    open: () => {
      const g = ++generation;
      events.push(`open ${g}`);
      return Promise.resolve({
        g,
        detach: (): Promise<ControlResult> => {
          events.push(`detach ${g}`);
          return Promise.resolve(
            refuse === undefined ? { ok: true } : { ok: false, reason: refuse },
          );
        },
      });
    },
    current: () => runtimeStaleness(state, ENTRY, network) === undefined,
    released: () => {
      events.push("exited");
      return Promise.resolve();
    },
  });
  return { events, ...result };
}

describe("a reused runtime and the proxy it started with", () => {
  it("is replaced when the client's proxy environment differs", async () => {
    const state = runtimeStartedWith("http://proxy.example:8080");
    const { events } = await openAgainst(state, "http://other.example:3128");
    expect(events).toEqual(["open 1", "detach 1", "exited", "open 2"]);
  });

  it("is replaced when only the proxy's credentials changed", async () => {
    const state = runtimeStartedWith(PROXY);
    const { events } = await openAgainst(state, "http://alice:new@proxy.example:8080");
    expect(events).toEqual(["open 1", "detach 1", "exited", "open 2"]);
  });

  it("is reused when the proxy environment is the same", async () => {
    const state = runtimeStartedWith(PROXY);
    const { events, stale } = await openAgainst(state, PROXY);
    expect(events).toEqual(["open 1"]);
    expect(stale).toBeUndefined();
  });

  it("follows the network.proxy setting the runtime installed, not only the environment", () => {
    const state = mkdtempSync(join(tmpdir(), "sypi-proxy-state-"));
    dirs.push(state);
    installNetworkProxy("off");
    recordRuntimeWorkspace(state, tmpdir());
    expect(runtimeStaleness(state, ENTRY, networkStamp("off", {}))).toBeUndefined();
    expect(runtimeStaleness(state, ENTRY, networkStamp("", {}))).toBe("network");
  });

  it("counts a runtime that recorded no network stamp as different", () => {
    const state = runtimeStartedWith("");
    const path = join(state, "runtime-workspace.json");
    const record = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    delete record["network"];
    writeFileSync(path, JSON.stringify(record));
    expect(runtimeStaleness(state, ENTRY, networkStamp("", {}))).toBe("network");
  });

  it("is kept while busy, and the user is told it still uses the old proxy and when it switches", async () => {
    const state = runtimeStartedWith("http://proxy.example:8080");
    const reason = "a run is active or queued";
    const opened = await openAgainst(state, "http://other.example:3128", reason);
    expect(opened.events).toEqual(["open 1", "detach 1"]);
    expect(opened.stale).toBe(reason);

    const t = await mountTranscript();
    t.client.switchSession(CONNECTING_SESSION);
    postNoticeWhenOpen(t.client, staleNotice("network", opened.stale ?? ""));
    t.emit({ sessionId: "s1", seq: 1, type: "session.opened", title: "t" });
    adoptSession(t.client, "s1", []);
    t.client.flush();
    await t.settle();
    const frame = t.view.frame().replace(/\s+/g, " ");
    expect(frame).toContain("SyPi is still using the previous proxy settings because a run is");
    expect(frame).toContain("It switches the next time you start SyPi with no task running");
  });

  it("writes only a hash of the proxy, never the proxy or its credentials", () => {
    const state = runtimeStartedWith(PROXY);
    const text = readFileSync(join(state, "runtime-workspace.json"), "utf8");
    expect(text).not.toContain("proxy.example");
    expect(text).not.toContain("s3cret");
    expect(JSON.parse(text)).toMatchObject({ network: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("shows a notice posted on the stand-in once the runtime names the session it adopted", async () => {
    const t = await mountTranscript();
    t.client.switchSession(CONNECTING_SESSION);
    postNoticeWhenOpen(t.client, staleNotice("build", "another client is attached"));
    adoptSession(t.client, undefined, []);
    t.client.switchSession("s2");
    t.emit({ sessionId: "s2", seq: 1, type: "session.opened", title: "t" });
    await t.settle();
    expect(t.view.frame().replace(/\s+/g, " ")).toContain(
      "SyPi is still using the previous version of SyPi because another client is attached",
    );
  });
});

async function mountTranscript() {
  const t = await mountFeature(transcriptFeature, ["transcript"], { columns: 100, rows: 20 });
  unmounts.push(() => t.view.unmount());
  return t;
}
