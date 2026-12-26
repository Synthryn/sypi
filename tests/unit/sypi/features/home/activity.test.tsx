import { describe, expect, it } from "vitest";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { memoryStorage, NOW } from "./harness.tsx";
import {
  parseActivity,
  watchActivity,
} from "../../../../../apps/sypi/src/features/home/activity.ts";

function setup(initial?: unknown, isPrivate?: () => boolean) {
  const client = createClientStore({ schedule: () => () => undefined });
  const app = createAppStore({
    themeId: "x",
    runtime: { profile: "Default", workspace: "/work/api" },
  });
  const storage = memoryStorage(initial);
  let now = NOW;
  const watcher = watchActivity({
    client,
    app,
    storage,
    now: () => now,
    ...(isPrivate === undefined ? {} : { isPrivate }),
  });
  const say = (seq: number, messageId: string) => {
    client.push({
      sessionId: "s1",
      seq,
      type: "message.started",
      messageId,
      role: "user",
    });
    client.flush();
  };
  return { client, storage, watcher, say, advance: (ms: number) => void (now += ms) };
}

describe("session activity", () => {
  it("records where a session ran, how many messages it holds and when one last arrived", () => {
    const t = setup();
    t.client.switchSession("s1");
    t.say(1, "m1");
    t.advance(60_000);
    t.say(2, "m2");
    expect(parseActivity(t.storage.text())["s1"]).toEqual({
      workspace: "/work/api",
      title: undefined,
      messages: 2,
      at: NOW + 60_000,
    });
    t.watcher.stop();
  });

  it("keeps the first line of the first request as the session's title", () => {
    const t = setup();
    t.client.switchSession("s1");
    t.say(1, "m1");
    t.client.push(
      {
        sessionId: "s1",
        seq: 2,
        type: "block.delta",
        messageId: "m1",
        blockId: "b1",
        text: "Fix the build\nplease",
      },
      { sessionId: "s1", seq: 3, type: "message.started", messageId: "m2", role: "assistant" },
    );
    t.client.flush();
    expect(parseActivity(t.storage.text())["s1"]?.title).toBe("Fix the build");
    t.watcher.stop();
  });

  it("writes nothing while nothing arrives", () => {
    const t = setup();
    t.client.switchSession("s1");
    t.client.flush();
    expect(t.storage.text()).toBeUndefined();
    t.watcher.stop();
  });

  it("a private run records nothing about a session it started", () => {
    const old = { workspace: "/work/api", title: "Older", messages: 3, at: 1 };
    let hidden = true;
    const t = setup({ s0: old }, () => hidden);
    t.client.switchSession("s1");
    t.say(1, "m1");
    expect(t.watcher.book()["s1"]?.messages).toBe(1);
    expect(parseActivity(t.storage.text())).toEqual({ s0: old });
    // Turned off, the session is kept, so it is recorded from then on.
    hidden = false;
    t.say(2, "m2");
    expect(Object.keys(parseActivity(t.storage.text())).toSorted()).toEqual(["s0", "s1"]);
    t.watcher.stop();
  });

  it("a private run still records activity in a session it only opened", () => {
    const old = { workspace: "/work/api", title: "Older", messages: 0, at: 1 };
    const t = setup({ s1: old }, () => true);
    t.client.switchSession("s1");
    t.say(1, "m1");
    expect(parseActivity(t.storage.text())["s1"]).toMatchObject({ messages: 1, at: NOW });
    t.watcher.stop();
  });

  it("ignores a file that is not a record of sessions", () => {
    expect(parseActivity("[1,2]")).toEqual({});
    expect(parseActivity("{")).toEqual({});
    expect(parseActivity('{"a":{"messages":"x","at":1},"b":{"messages":2,"at":3}}')).toEqual({
      b: { workspace: undefined, title: undefined, messages: 2, at: 3 },
    });
  });
});
