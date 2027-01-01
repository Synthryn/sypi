import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { followAttach } from "../../../../apps/sypi/src/follow-attach.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { parseArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { scene } from "./reconnect-fixture.ts";

type Scene = Awaited<ReturnType<typeof scene>>;
type Window = Awaited<ReturnType<Scene["window"]>>;

const filesOf = (runtime: Scene): string[] => {
  const folder = join(runtime.stateDirectory, "home", "unsent");
  return existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name)) : [];
};
const sessionOf = (window: Window): string => window.client.get().activeSessionId ?? "";
const draftOf = ({ client }: Window): string =>
  client.get().ui[client.get().activeSessionId ?? ""]?.draft ?? "";
/** `target` with some members replaced; the rest is read from it when asked for. */
const instead = <T extends object>(target: T, members: Partial<T>): T =>
  new Proxy(target, {
    get: (from, name) => Reflect.get(name in members ? members : from, name) as unknown,
  });

/** What the app does once the runtime is there, with `prompt` on its command line. */
function begin(
  runtime: Scene,
  window: Window,
  options: {
    prompt?: string;
    private?: boolean;
    send?: RuntimeControl["send"];
  } = {},
): Promise<void> {
  const home = join(runtime.stateDirectory, "home");
  const argv = ["--state-directory", runtime.stateDirectory];
  return followAttach(Promise.resolve(window.session), {
    session: window.session,
    store: createAppStore({ themeId: "", runtime: undefined }),
    early: undefined,
    arrived: Promise.resolve(),
    failed: (error) => {
      throw error;
    },
    launch: {
      control: instead(window.control, {
        send: options.send ?? ((...message) => window.control.send(...message)),
      }),
      carry: [],
      args: parseArguments(
        [...argv, ...(options.prompt === undefined ? [] : [options.prompt])],
        {},
      ),
      where: { home, workspace: window.session.status.workspace },
      config: createStore(testConfig({ session: { private: options.private === true } })),
      client: window.client,
      actions: { run: () => undefined } as never,
    },
  });
}

/** A window that sends `prompt` and never hears back, because `lost` does not get through. */
async function cutOff(
  runtime: Scene,
  lost: "requests" | "replies",
  prompt: string,
  isPrivate = false,
): Promise<Window> {
  const window = await runtime.window({ private: isPrivate });
  void begin(runtime, window, {
    prompt,
    private: isPrivate,
    send: (text) => {
      window.line.lose(lost);
      return window.control.send(text);
    },
  });
  await eventually(() => {
    window.client.flush();
    const seen = lost === "replies" ? runtime.requests.join("\n") : window.texts(sessionOf(window));
    expect(seen).toContain(prompt);
  });
  return window;
}

describe("a message on its way when the client ends", () => {
  it("is in the message box of the next start when the runtime never got it", async () => {
    const runtime = await scene();
    await cutOff(runtime, "requests", "never arrived");
    const next = await runtime.window();
    await begin(runtime, next);
    expect(draftOf(next)).toBe("never arrived");
    expect(next.texts()).toContain("It is in the message box");
    expect(runtime.requests).toEqual([]);
    // It stays kept until it leaves the message box.
    expect(filesOf(runtime)).toHaveLength(1);
    next.client.setDraft(next.id, "");
    expect(filesOf(runtime)).toEqual([]);
  });

  it("is only in its session when the runtime took it", async () => {
    const runtime = await scene();
    const gone = await cutOff(runtime, "replies", "did arrive");
    expect(filesOf(runtime)).toHaveLength(1);
    const next = await runtime.window();
    await begin(runtime, next);
    expect(draftOf(next)).toBe("");
    expect(next.texts()).not.toContain("message box");
    expect(filesOf(runtime)).toEqual([]);
    const rows = await next.control.library?.recorded?.recent(sessionOf(gone), 10);
    expect(rows?.map((row) => row.text)).toContain("did arrive");
    expect(runtime.requests).toHaveLength(1);
  });

  it("comes back with a warning when its session cannot be read", async () => {
    const runtime = await scene();
    await cutOff(runtime, "replies", "who knows");
    const next = await runtime.window();
    const library = next.session.control.library;
    if (library?.recorded === undefined) throw new Error("no saved sessions");
    const recorded = instead(library.recorded, {
      admissions: () => Promise.reject(new Error("damaged")),
    });
    const control = instead(next.session.control, { library: instead(library, { recorded }) });
    await begin(runtime, { ...next, session: instead(next.session, { control }) });
    expect(draftOf(next)).toBe("who knows");
    expect(next.texts()).toContain("may not have been sent");
    expect(next.texts()).toContain("damaged");
  });

  it("leaves no file once the runtime answered", async () => {
    const runtime = await scene();
    const window = await runtime.window();
    await begin(runtime, window, { prompt: "answered" });
    await eventually(() => expect(runtime.requests.join("\n")).toContain("answered"));
    expect(filesOf(runtime)).toEqual([]);
  });

  it("is written nowhere by a private window, which leaves the others' alone", async () => {
    const runtime = await scene();
    await cutOff(runtime, "requests", "a secret", true);
    expect(filesOf(runtime)).toEqual([]);
    await cutOff(runtime, "requests", "ordinary");
    const hidden = await runtime.window({ private: true });
    await begin(runtime, hidden, { private: true });
    expect(draftOf(hidden)).toBe("");
    expect(filesOf(runtime)).toHaveLength(1);
  });

  it("is left alone while its own window is open, and taken over once that is gone", async () => {
    const runtime = await scene();
    await cutOff(runtime, "requests", "of a window");
    const [file = ""] = filesOf(runtime);
    const belongsTo = (pid: number): void => {
      const entry = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify({ ...entry, window: randomUUID(), pid }));
    };
    belongsTo(process.pid);
    const second = await runtime.window();
    await begin(runtime, second);
    expect(draftOf(second)).toBe("");
    belongsTo(spawnSync(process.execPath, ["--version"]).pid);
    const third = await runtime.window();
    await begin(runtime, third);
    expect(draftOf(third)).toBe("of a window");
  });
});

describe("the files of messages that were on their way", () => {
  it("give a message to one of two windows that start at once", async () => {
    const runtime = await scene();
    await cutOff(runtime, "requests", "only once");
    const windows = [await runtime.window(), await runtime.window()];
    await Promise.all(windows.map((window) => begin(runtime, window)));
    expect(windows.map(draftOf).toSorted()).toEqual(["", "only once"]);
    expect(filesOf(runtime)).toHaveLength(1);
  });

  // The administrator and Windows read a file whatever its mode says.
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "do not end the start when one cannot be read",
    async () => {
      const runtime = await scene();
      await cutOff(runtime, "requests", "the other one");
      const locked = join(runtime.stateDirectory, "home", "unsent", `${randomUUID()}.json`);
      writeFileSync(locked, "{}", { mode: 0o000 });
      const next = await runtime.window();
      await begin(runtime, next);
      expect(draftOf(next)).toBe("the other one");
      expect(filesOf(runtime)).toContain(locked);
    },
  );

  it("are removed when a crash left them half-written, but not while they are being written", async () => {
    const runtime = await scene();
    await cutOff(runtime, "requests", "whole");
    const half = (pid: number): string => {
      const path = join(
        runtime.stateDirectory,
        "home",
        "unsent",
        `${randomUUID()}.json.${pid}.tmp`,
      );
      writeFileSync(path, '{"text":"half');
      return path;
    };
    const dead = half(spawnSync(process.execPath, ["--version"]).pid);
    const writing = half(process.pid);
    await begin(runtime, await runtime.window());
    expect(filesOf(runtime)).not.toContain(dead);
    expect(filesOf(runtime)).toContain(writing);
  });

  it("do not claim that a message was not sent when its session is gone", async () => {
    const runtime = await scene();
    const gone = await cutOff(runtime, "replies", "did arrive");
    const session = sessionOf(gone);
    await eventually(() => expect(runtime.requests).toHaveLength(1));
    const [file = ""] = filesOf(runtime);
    const kept = readFileSync(file, "utf8");
    await gone.session.close();
    const next = await runtime.window();
    await eventually(async () =>
      expect(await next.control.library?.remove?.({ id: session })).toMatchObject({ ok: true }),
    );
    writeFileSync(file, kept); // as a window that was killed leaves it
    await begin(runtime, next);
    expect(draftOf(next)).toBe("did arrive");
    expect(next.texts()).toContain("may not have been sent");
    expect(next.texts()).not.toContain("was not sent");
  });
});

describe("a message whose reply was lost with the connection", () => {
  it("leaves the message box once the window is back and the runtime has it", async () => {
    const runtime = await scene();
    const window = await cutOff(runtime, "replies", "did arrive");
    const session = sessionOf(window);
    window.line.cut();
    await window.reconnected();
    await eventually(() => expect(window.texts(session)).toContain("answer 1"));
    await eventually(() => expect(draftOf(window)).toBe(""));
    expect(filesOf(runtime)).toEqual([]);
    // The same words again are a new message.
    await window.ask("did arrive");
    expect(runtime.requests).toHaveLength(2);
  });

  it("leaves what was typed behind it in the message box", async () => {
    const runtime = await scene();
    const window = await cutOff(runtime, "replies", "did arrive");
    let back: (() => void) | undefined;
    window.line.cut(new Promise((done) => (back = done)));
    await eventually(() => expect(draftOf(window)).toBe("did arrive"));
    window.client.setDraft(sessionOf(window), "did arrive\n\nand this is new");
    back?.();
    await window.reconnected();
    await eventually(() => expect(draftOf(window)).toBe("and this is new"));
    expect(filesOf(runtime)).toEqual([]);
  });

  it("is not sent twice by an Enter that comes before the message box is emptied", async () => {
    const runtime = await scene();
    const window = await cutOff(runtime, "replies", "did arrive");
    let again: ReturnType<typeof window.control.send> | undefined;
    window.session.onAttach?.(() => {
      again = window.control.send("did arrive");
    });
    window.line.cut();
    await window.reconnected();
    await eventually(() => expect(again).toBeDefined());
    expect(await again).toMatchObject({ ok: true });
    await eventually(() => expect(window.texts(sessionOf(window))).toContain("answer 1"));
    expect(runtime.requests).toHaveLength(1);
  });

  it("stays in the message box when the runtime never got it", async () => {
    const runtime = await scene();
    const window = await cutOff(runtime, "requests", "never arrived");
    window.line.cut();
    await window.reconnected();
    await eventually(() => expect(draftOf(window)).toBe("never arrived"));
    await window.ask("never arrived");
    expect(runtime.requests).toHaveLength(1);
  });
});
