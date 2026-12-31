import { describe, expect, it } from "vitest";
import { openLaunchSession } from "../../../../../apps/sypi/src/features/session-commands/launch.ts";
import type { LaunchArguments } from "../../../../../apps/sypi/src/runtime/launch-args.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";

const argsWith = (extra: Partial<LaunchArguments>): LaunchArguments =>
  ({
    profile: undefined,
    resume: undefined,
    addDirs: [],
    fork: undefined,
    model: undefined,
    effort: undefined,
    overrides: [],
    prompt: undefined,
    ...extra,
  }) as LaunchArguments;

function launch(extra: Partial<LaunchArguments>) {
  const log: string[] = [];
  const client = createClientStore();
  client.push({ type: "session.opened", sessionId: "first", seq: 1, title: "" });
  const real = {
    sessionId: "first",
    models: {},
    admin: {},
    control: {
      library: {
        list: async () => [{ id: "old", title: "old", sequence: "1", archived: false }],
        resume: async (s: { id: string }) => {
          log.push(`resume:${s.id}`);
          return { ok: true, sessionId: s.id };
        },
      },
    },
  };
  const control = {
    newSession: async () => {
      log.push("new");
      return { ok: true, sessionId: "fresh" };
    },
    send: async (text: string) => {
      log.push(`send:${text}`);
      return { ok: true };
    },
  };
  const run = () =>
    openLaunchSession({
      real: real as never,
      control: control as never,
      carry: [],
      args: argsWith(extra),
      where: { home: "/nonexistent", workspace: "/w" },
      config: {
        get: () => ({ privacy: { private: false }, launch: { resumeLast: false } }),
      } as never,
      client,
      actions: { run: async () => undefined } as never,
      diagnostics: { report() {} },
    });
  return { log, run, client };
}

describe("launch prompt", () => {
  it("opens a new session and sends the prompt once as its first message", async () => {
    const { log, run } = launch({ prompt: "fix the failing test" });
    await run();
    expect(log).toEqual(["new", "send:fix the failing test"]);
  });

  it("sends the prompt into the resumed session after it opens", async () => {
    const { log, run } = launch({ prompt: "go on", resume: { kind: "id", id: "old" } });
    await run();
    expect(log).toEqual(["resume:old", "send:go on"]);
  });

  it("starts the session of a --continue that found none as one this run started", async () => {
    const { log, run } = launch({ resume: { kind: "last" }, prompt: "go on" });
    await run();
    expect(log).toEqual(["new", "send:go on"]);
  });

  it("keeps no row for the empty session it left, but one for a session with messages", async () => {
    const left = launch({ resume: { kind: "last" } });
    await left.run();
    expect(left.client.get().entities.sessions).not.toHaveProperty("first");

    const used = launch({ resume: { kind: "last" } });
    used.client.push({
      type: "message.started",
      sessionId: "first",
      seq: 2,
      messageId: "m",
      role: "user",
    });
    await used.run();
    expect(used.client.get().entities.sessions).toHaveProperty("first");
  });

  it("sends nothing without a prompt", async () => {
    const { log, run } = launch({});
    await run();
    expect(log.some((entry) => entry.startsWith("send:"))).toBe(false);
  });
});
