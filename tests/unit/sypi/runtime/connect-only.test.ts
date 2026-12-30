import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import type { Arguments, ToolAccess } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import { connectRuntimeFor } from "../../../../apps/sypi/src/runtime/open.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { chunk } from "./offline-runtime-fixture.ts";

const ACCESS: ToolAccess = { files: "", fileWrites: "", commands: [], commandApproval: "ask" };
const EXTENSIONS = {
  policy: () => ({
    enableScope: "profile" as const,
    settleMode: "drain" as const,
    purgeOnRemove: false,
  }),
};
const cleanup: (() => Promise<void> | void)[] = [];
let root: string;
let state: string;
let workspace: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-guest-")));
  state = join(root, "theirs", "state");
  workspace = join(root, "project");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  mkdirSync(workspace);
  vi.stubEnv("SYPI_HOME", join(root, "mine"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
});

afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
  vi.unstubAllEnvs();
});

const connectTo = (directory: string): Arguments => ({
  stateDirectory: directory,
  connectOnly: true,
  workspace: undefined,
  config: undefined,
  fixture: undefined,
  fixtureApproval: undefined,
  fixtureProvider: false,
  fixtureScenario: undefined,
});

const newClient = (): ClientStore => createClientStore({ schedule: () => () => undefined });

/** Someone else's runtime: its model answers "answer N", held back while `hold` is set. */
async function theirRuntime() {
  const requests: string[] = [];
  let held: Promise<void> | undefined;
  const app = await startPrivateRuntimeApplication({
    stateDirectory: state,
    workspaceDirectory: workspace,
    idleTimeoutMs: 600_000,
    provider: {
      kind: "chat-completions",
      service: "cerebras",
      cerebras: { reasoningEffort: "low", clearThinking: true },
      label: "Offline",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "key", model: "qwen-3.8-27b" },
      fetcher: async (_url, init) => {
        requests.push(typeof init?.body === "string" ? init.body : "");
        const number = requests.length;
        const stopped = new Promise<never>((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
        await Promise.race([held, stopped]);
        return new Response(chunk(`answer ${number}`), {
          headers: { "content-type": "text/event-stream" },
        });
      },
    },
  });
  let left = false;
  const leaving = app.waitForIdle().then(() => {
    left = true;
    return undefined;
  });
  cleanup.push(async () => {
    await app.stopActiveWork();
    await app.waitForActiveDispatches();
    await app.close();
  });
  return {
    requests,
    hold() {
      let release!: () => void;
      held = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
    /** Whether it decides to exit within half a second; one asked to does so at once. */
    async leaves(): Promise<boolean> {
      // test-lint-allow no-real-sleep: a runtime that stays gives no event
      await Promise.race([leaving, delay(500)]);
      return left;
    },
    /** The window of the person it belongs to. */
    async window(client: ClientStore): Promise<RuntimeSession> {
      const session = await connectRuntime(
        { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
        workspace,
        client,
        { ...EXTENSIONS, checkout: undefined, interactive: true },
      );
      cleanup.push(() => session.close());
      return session;
    },
  };
}

async function guest(client: ClientStore, where = workspace, notices: string[] = []) {
  const session = await connectRuntimeFor(
    connectTo(state),
    where,
    client,
    250,
    ACCESS,
    EXTENSIONS,
    () => "",
    (text) => void notices.push(text),
  );
  cleanup.push(() => session.close());
  return session;
}

const sentence = (folder: string, held: string) =>
  `SyPi cannot work in ${folder} because that folder holds its own data (${held}); go into a project folder and start it there`;

describe("a folder that holds SyPi's own data", () => {
  it("is refused in one sentence before a runtime is started", async () => {
    const own = join(root, "mine", "state");
    const args: Arguments = { ...connectTo(own), stateDirectory: undefined, connectOnly: false };
    await expect(
      connectRuntimeFor(args, root, newClient(), 250, ACCESS, EXTENSIONS, () => ""),
    ).rejects.toThrow(sentence(root, own));
    expect(readdirSync(own)).toEqual([]);
  });

  it("is refused with the same sentence by a runtime that already runs", async () => {
    await theirRuntime();
    await expect(guest(newClient(), root)).rejects.toThrow(sentence(root, state));
  });
});
