import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { openRuntime } from "../../../../apps/sypi/src/headless/index.ts";
import { parseHeadless } from "../../../../apps/sypi/src/headless/args.ts";
import type { RuntimePolicy } from "../../../../apps/sypi/src/runtime/connect-shared.ts";

const sent: RuntimePolicy[] = [];
vi.mock("../../../../apps/sypi/src/runtime/attach.ts", () => ({ beginEarlyLaunch: () => {} }));
vi.mock("../../../../apps/sypi/src/runtime/open.ts", () => ({
  connectRuntimeFor: () =>
    Promise.resolve({
      setPolicy: (policy: RuntimePolicy) => {
        sent.push(policy);
        return Promise.resolve({ ok: true });
      },
    }),
  stateDirectoryFor: () => "state",
}));

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** What `openRuntime` reports for a settings file with `text` (none when undefined). */
async function enabledBy(text: string | undefined): Promise<boolean | undefined> {
  const root = mkdtempSync(join(tmpdir(), "sypi-host-setting-"));
  roots.push(root);
  mkdirSync(join(root, "home", "config"), { recursive: true });
  if (text !== undefined) writeFileSync(join(root, "home", "config", "settings.toml"), text);
  const options = parseHeadless(["--mode", "ndjson", "--workspace", root], {});
  const session = await openRuntime(options, { SYPI_HOME: join(root, "home") }, {} as never);
  return session.hostToolsEnabled;
}

it("headless.hostTools in the settings file turns host tools on, and they are off by default", async () => {
  expect(await enabledBy("[headless]\nhostTools = true\n")).toBe(true);
  expect(await enabledBy(undefined)).toBe(false);
  expect(await enabledBy("[headless]\nhostTools = false\n")).toBe(false);
});

it("a headless run tells the runtime the user's cache retention", async () => {
  await enabledBy('[models]\ncacheRetention = "long"\n');
  expect(sent.at(-1)?.modelRequest.cacheRetention).toBe("long");
});
