import { describe, expect, it } from "vitest";
import { terminalOptions } from "../../../../apps/sypi/src/bindings-key.ts";
import { printOnExitFeature } from "../../../../apps/sypi/src/features/print-on-exit/index.ts";
import { followWorkspace } from "../../../../apps/sypi/src/run-app.ts";
import { signal } from "../../../../apps/sypi/src/runtime/signal.ts";
import { withFinished, writtenStore } from "../../../../apps/sypi/src/shell/inline-written.ts";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import type { UiEvent } from "../../../../apps/sypi/src/state/events.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";

type Unsent<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

function session() {
  const client = createClientStore();
  let seq = 0;
  const send = (...events: Unsent<UiEvent>[]): void => {
    for (const event of events) client.push({ ...event, sessionId: "one", seq: ++seq });
    client.flush();
  };
  const say = (id: string, role: "user" | "assistant", text: string): void =>
    send(
      { type: "message.started", messageId: id, role },
      { type: "block.delta", messageId: id, blockId: `${id}-b`, text },
    );
  client.switchSession("one");
  return { client, send, say };
}

/** What the inline shell does after each change. */
const write = (client: ClientStore): void => {
  writtenStore(client).set((now) => withFinished(now, client.get(), "one"));
};

function printed(client: ClientStore): string {
  let out = "";
  const config = createStore(testConfig({ ui: { printOnExit: true } }));
  const uninstall = printOnExitFeature({
    write: (text) => (out += text),
    interactive: () => true,
  }).install({
    client,
    config,
    app: createAppStore({ themeId: config.get().theme.id, runtime: undefined }),
    slots: createSlotRegistry(),
    actions: createActionRegistry(
      () => ({}),
      () => undefined,
    ),
  });
  uninstall?.();
  return out;
}

describe("inline mode and the terminal", () => {
  it("leaves no footer behind on quit", () => {
    expect(terminalOptions(testConfig({ ui: { mode: "inline" } })).advanced).toMatchObject({
      exitFooter: "clear",
    });
  });

  it("marks prompts and replies, and closes a finished turn once with its exit code", () => {
    const s = session();
    const entries = () =>
      writtenStore(s.client)
        .get()
        .entries.map((entry) => (entry.kind === "session" ? entry.title : entry.mark));
    s.say("u1", "user", "ALPHA");
    s.send({ type: "run.started", runId: "r1" });
    s.say("a1", "assistant", "BRAVO");
    write(s.client);
    expect(entries()).toEqual(["prompt"]);
    s.send({ type: "run.finished", runId: "r1", status: "done" });
    write(s.client);
    write(s.client);
    expect(entries()).toEqual(["prompt", "output", { end: 0 }]);
    s.say("u2", "user", "CHARLIE");
    write(s.client);
    s.send({ type: "run.started", runId: "r2" });
    s.send({ type: "run.finished", runId: "r2", status: "failed" });
    write(s.client);
    expect(entries().slice(3)).toEqual(["prompt", { end: 1 }]);
  });

  it("keeps a run whose saved rows are not read yet, until they are or the connection is lost", () => {
    const s = session();
    const texts = () =>
      writtenStore(s.client)
        .get()
        .entries.map((entry) => (entry.kind === "message" ? entry.id : entry.kind));
    for (const run of ["r1", "r2"]) {
      s.say(`user-${run}`, "user", "ALPHA");
      s.send({ type: "run.started", runId: run });
      s.say(`assistant-${run}`, "assistant", "BRAVO");
      s.client.setUnread([run]);
      s.send({ type: "run.finished", runId: run, status: "done" });
      s.say(`next-${run}`, "user", "CHARLIE");
      write(s.client);
      expect(texts().at(-1)).toBe(`user-${run}`);
      if (run === "r1") s.client.setUnread([]);
      else s.client.setLost(true);
      write(s.client);
      expect(texts().at(-1)).toBe("end");
      s.client.withdraw("one", `next-${run}`);
    }
  });

  it("prints on exit only what the scrollback does not hold", () => {
    const s = session();
    s.say("u1", "user", "ALPHA");
    s.send({ type: "run.started", runId: "r1" });
    s.say("a1", "assistant", "BRAVO");
    write(s.client);
    expect(printed(s.client)).toBe("\nBRAVO\n");
    s.send({ type: "run.finished", runId: "r1", status: "done" });
    write(s.client);
    expect(printed(s.client)).toBe("");
  });

  it("reports the working directory once SyTUI is up and at each change", async () => {
    const reported: string[] = [];
    const store = createAppStore({
      themeId: "dark",
      runtime: { profile: "p", workspace: "/first" },
    });
    const [ready, start] = signal();
    const stop = followWorkspace(
      { setWorkingDirectory: (path: string) => reported.push(path) },
      store,
      ready,
    );
    expect(reported).toEqual([]);
    start();
    await ready;
    const move = (workspace: string) =>
      store.set((now) => ({ ...now, runtime: { profile: "p", workspace } }));
    move("/first");
    move("/second");
    move("/bad\u0007path");
    stop();
    move("/third");
    expect(reported).toEqual(["/first", "/second"]);
  });
});
