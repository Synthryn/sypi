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
      return text === "refused" ? { ok: false, reason: "not now" } : { ok: true };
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

  it.each([
    { line: "--continue that found none", extra: { resume: { kind: "last" } } },
    { line: "--continue of one that is gone", extra: { resume: { kind: "id", id: "gone" } } },
    { line: "--fork of one that is gone", extra: { fork: "gone" } },
    { line: "--resume, whose picker is open", extra: { resume: { kind: "pick" } } },
  ] as const)("leaves the prompt of a $line in the message box", async ({ extra }) => {
    const { log, run, client } = launch({ ...extra, prompt: "go on" });
    await run();
    expect(log).toEqual([]);
    expect(client.get().activeSessionId).toBe("first");
    expect(client.get().ui["first"]?.draft).toBe("go on");
  });

  it("puts a prompt the runtime refused in the message box, before what was typed", async () => {
    const { log, run, client } = launch({ prompt: "refused" });
    client.setDraft("fresh", "typed");
    await run();
    expect(log).toEqual(["new", "send:refused"]);
    expect(client.get().ui["fresh"]?.draft).toBe("refused\n\ntyped");
  });

  it("sends nothing without a prompt", async () => {
    const { log, run } = launch({});
    await run();
    expect(log.some((entry) => entry.startsWith("send:"))).toBe(false);
  });
});
