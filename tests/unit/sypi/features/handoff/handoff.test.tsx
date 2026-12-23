import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { eventually } from "../../../../helpers/eventually.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRuntimeAdapter,
  type RuntimeEntry,
} from "../../../../../apps/sypi/src/runtime/adapter.ts";
import type {
  ControlResult,
  RuntimeControl,
  SideOutcome,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { HandoffSummaryRequest } from "../../../../../apps/sypi/src/runtime/handoff-control.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { handoffFeature } from "../../../../../apps/sypi/src/features/handoff/index.tsx";
import { SESSION_HANDOFF } from "../../../../../apps/sypi/src/features/handoff/model.ts";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

/** A runtime that writes a summary on request and starts one new session. */
class FakeHandoff {
  readonly summaries: HandoffSummaryRequest[] = [];
  readonly starts: { excerpt: string }[] = [];
  readonly titles: { id: string; title?: string }[] = [];
  readonly sent: string[] = [];
  readonly cancelled: string[] = [];
  outcome: Promise<SideOutcome> = Promise.resolve({
    status: "answered",
    text: "Goal: ship it\nNext: run the tests",
  });
  starting: Promise<{ ok: true; sessionId: string } | { ok: false; reason: string }> =
    Promise.resolve({ ok: true, sessionId: "s003" });
  control = {
    handoff: {
      summarize: (_id: string, request: HandoffSummaryRequest) => {
        this.summaries.push(request);
        return this.outcome;
      },
      start: (request: { excerpt: string }) => {
        this.starts.push(request);
        return this.starting;
      },
    },
    library: {
      list: () => Promise.resolve([{ id: "s003" }]),
      update: (item: { id: string }, change: { title?: string }) => {
        this.titles.push({ id: item.id, ...change });
        return Promise.resolve({ ok: true });
      },
    },
    side: {
      ask: () => Promise.resolve({ status: "cancelled" as const }),
      cancel: (id: string): Promise<ControlResult> => {
        this.cancelled.push(id);
        return Promise.resolve({ ok: true });
      },
    },
    send: (text: string): Promise<ControlResult> => {
      this.sent.push(text);
      return Promise.resolve({ ok: true });
    },
  } as unknown as RuntimeControl;
}

const entry = (
  id: string,
  kind: RuntimeEntry["kind"],
  content: string,
  extra = {},
): RuntimeEntry => ({
  id,
  kind,
  status: "completed",
  content,
  ...extra,
});

async function mount(
  runtime: FakeHandoff,
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns?: number; rows?: number } = {},
) {
  const m = await mountFeature(handoffFeature({ control: runtime.control }), ["palette"], {
    // The sheet would otherwise rise in over a few frames, and a press before it lands misses the button.
    settings: { ...settings, progress: { reduceMotion: true, ...settings["progress"] } },
    ...size,
  });
  unmounts.push(() => m.view.unmount());
  m.client.switchSession("s002");
  // The session's own title comes from the catalogue, never the profile's label.
  m.client.push({ type: "session.opened", sessionId: "s002", seq: 1, title: "Old work" });
  createRuntimeAdapter(m.client).ingest({
    profile: { id: "p", label: "Work profile" },
    projection: {
      identity: { sessionId: "s002" },
      submissions: [],
      waitingApprovals: [],
      recent: [],
    },
    transcript: [
      entry("user-1", "user", "build the thing"),
      entry("assistant-1", "assistant", "done building it"),
      entry("assistant-2", "assistant", "Provider request failed", { status: "failed" }),
      entry("user-2", "user", "now test it"),
    ],
    activity: {
      intent: null,
      asks: [],
      jobs: [],
      tools: [],
      todos: [
        {
          name: "Plan",
          items: [
            { content: "write tests", status: "in_progress" },
            { content: "already done", status: "done" },
          ],
        },
      ],
    },
  } as never);
  m.client.flush();
  await m.settle();
  const texts = (sessionId: string): string[] => {
    m.client.flush();
    return (m.client.get().entities.sessions[sessionId]?.messageIds ?? []).map((id) =>
      (m.client.get().entities.messages[id]?.blockIds ?? [])
        .map((blockId) => m.client.get().entities.blocks[blockId]?.text ?? "")
        .join(""),
    );
  };
  const press = async (label: string): Promise<void> => {
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: label }));
    await m.settle();
  };
  return { ...m, texts, press };
}

describe("/handoff", () => {
  it("asks the model for a summary of the conversation, the open to-dos and the focus", async () => {
    const runtime = new FakeHandoff();
    const m = await mount(runtime);
    expect(await m.actions.run(SESSION_HANDOFF, "the auth tests")).toEqual({ ok: true });
    await m.settle();
    const [request] = runtime.summaries;
    expect(request?.role).toBe("fast");
    expect(request?.instructions).toContain("handoff summary");
    expect(request?.instructions).toContain("Give extra weight to: the auth tests");
    expect(request?.material).toContain(
      "User: build the thing\n\nAssistant: done building it\n\nUser: now test it",
    );
    expect(request?.material).toContain("- [in_progress] write tests");
    expect(request?.material).not.toContain("already done");
    expect(request?.material).not.toContain("Provider request failed");
    expect(m.view.frame()).toContain("Goal: ship it");
  });

  it("starts a new session seeded with the edited summary and leaves the original alone", async () => {
    const runtime = new FakeHandoff();
    const m = await mount(runtime);
    const original = m.texts("s002");
    await m.actions.run(SESSION_HANDOFF);
    await m.settle();
    await m.view.user.type(" plus edits");
    await m.settle();
    expect(m.view.frame()).toContain("plus edits");
    expect(runtime.starts).toEqual([]);
    await m.press("Start new session");
    await eventually(() => expect(runtime.sent).toHaveLength(1));
    expect(runtime.starts).toEqual([{ excerpt: "Old work" }]);
    expect(runtime.titles).toEqual([{ id: "s003", title: "Handoff from Old work" }]);
    expect(m.client.get().activeSessionId).toBe("s003");
    expect(runtime.sent).toHaveLength(1);
    expect(runtime.sent[0]).toContain("Goal: ship it\nNext: run the tests plus edits");
    expect(runtime.sent[0]).toContain("wait for my next instruction");
    expect(m.texts("s002")).toEqual(original);
    expect(m.texts("s003").at(-1)).toBe(
      "Continuing from Old work. The original session is unchanged.",
    );
    expect(m.view.frame()).not.toContain("Start new session");
  });

  it("starts nothing when the sheet is closed, and withdraws a summary still being written", async () => {
    const runtime = new FakeHandoff();
    runtime.outcome = new Promise(() => undefined);
    const m = await mount(runtime);
    void m.actions.run(SESSION_HANDOFF);
    await m.settle();
    expect(m.view.frame()).toContain("Writing the summary");
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(runtime.cancelled).toEqual(["handoff-1"]);
    expect(runtime.starts).toEqual([]);
    expect(m.view.frame()).not.toContain("Writing the summary");
  });

  it("says why when the summary fails", async () => {
    const runtime = new FakeHandoff();
    runtime.outcome = Promise.resolve({ status: "failed", reason: "no model is selected" });
    const m = await mount(runtime);
    await m.actions.run(SESSION_HANDOFF);
    await m.settle();
    expect(m.view.frame()).toContain("Could not hand off: no model is selected");
  });

  it("says why when the new session cannot start and stays in this one", async () => {
    const runtime = new FakeHandoff();
    runtime.starting = Promise.resolve({
      ok: false,
      reason: "a run is active; stop it before switching sessions",
    });
    const m = await mount(runtime);
    await m.actions.run(SESSION_HANDOFF);
    await m.settle();
    await m.press("Start new session");
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("a run is active");
    });
    expect(m.client.get().activeSessionId).toBe("s002");
    expect(runtime.sent).toEqual([]);
  });

  it("refuses with nothing said yet and without runtime support", async () => {
    const empty = new FakeHandoff();
    const m = await mountFeature(handoffFeature({ control: empty.control }), ["palette"]);
    unmounts.push(() => m.view.unmount());
    expect(await m.actions.run(SESSION_HANDOFF)).toEqual({
      ok: false,
      reason: "There is nothing to hand off yet",
    });
    const bare = await mountFeature(handoffFeature({ control: {} as RuntimeControl }), ["palette"]);
    unmounts.push(() => bare.view.unmount());
    expect(await bare.actions.run(SESSION_HANDOFF)).toEqual({
      ok: false,
      reason: "This runtime cannot hand off sessions",
    });
  });

  it("follows the settings: role, prompt, to-dos, conversation limit, names", async () => {
    const runtime = new FakeHandoff();
    const m = await mount(runtime, {
      handoff: {
        modelRole: "slow",
        prompt: "Summarize tersely.",
        includeTodos: false,
        maxChars: 2000,
        nameTemplate: "Next: {title}",
        seedTemplate: "Context: {summary}",
      },
    });
    await m.actions.run(SESSION_HANDOFF);
    await m.settle();
    expect(runtime.summaries[0]).toMatchObject({
      role: "slow",
      instructions: "Summarize tersely.",
    });
    expect(runtime.summaries[0]?.material).not.toContain("write tests");
    await m.press("Start new session");
    await eventually(() => expect(runtime.sent).toHaveLength(1));
    expect(runtime.titles[0]?.title).toBe("Next: Old work");
    expect(runtime.sent[0]).toBe("Context: Goal: ship it\nNext: run the tests");
  });

  it("reads a changed setting on the next handoff without a restart", async () => {
    const runtime = new FakeHandoff();
    const m = await mount(runtime);
    await m.actions.run(SESSION_HANDOFF);
    expect(runtime.summaries[0]?.role).toBe("fast");
    await m.settle();
    await m.press("Cancel");
    m.config.set(configWith({ handoff: { modelRole: "plan", includeFiles: false } }));
    await m.actions.run(SESSION_HANDOFF);
    expect(runtime.summaries[1]?.role).toBe("plan");
  });

  it("drops the oldest messages first when the conversation is over the limit", async () => {
    const runtime = new FakeHandoff();
    const m = await mount(runtime, { handoff: { maxChars: 2000 } });
    const long = "x".repeat(1900);
    createRuntimeAdapter(m.client).ingest({
      profile: { id: "p", label: "Work profile" },
      projection: {
        identity: { sessionId: "s002" },
        submissions: [],
        waitingApprovals: [],
        recent: [],
      },
      transcript: [
        entry("user-9", "user", long),
        entry("assistant-9", "assistant", "the latest reply"),
      ],
    } as never);
    m.client.flush();
    await m.actions.run(SESSION_HANDOFF);
    const material = runtime.summaries[0]?.material ?? "";
    expect(material).toContain("the latest reply");
    expect(material).not.toContain("build the thing");
    expect(material.length).toBeLessThanOrEqual(2000);
  });
  it("gives up on a summary that takes longer than the time limit and says so", async () => {
    const runtime = new FakeHandoff();
    runtime.outcome = new Promise(() => undefined);
    const m = await mount(runtime, { handoff: { timeoutSeconds: 1 } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const handoff = m.actions.run(SESSION_HANDOFF);
      await vi.advanceTimersByTimeAsync(999);
      expect(runtime.cancelled).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await handoff;
    } finally {
      vi.useRealTimers();
    }
    expect(runtime.cancelled).toEqual(["handoff-1"]);
    await m.settle();
    expect(m.view.frame()).toContain("took longer than 1 s");
  });

  it("writes the reviewed summary to a new file in the workspace folder when asked", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "sypi-handoff-"));
    try {
      const runtime = new FakeHandoff();
      const m = await mount(runtime, {
        handoff: { saveToDisk: true, directory: "notes/handoffs" },
      });
      m.app.set((state) => ({ ...state, runtime: { ...state.runtime, workspace } }) as never);
      await m.actions.run(SESSION_HANDOFF);
      await m.settle();
      await m.press("Start new session");
      await eventually(() => expect(runtime.sent).toHaveLength(1));
      const [file] = readdirSync(join(workspace, "notes", "handoffs"));
      expect(file).toMatch(/^handoff-.*\.md$/u);
      expect(readFileSync(join(workspace, "notes", "handoffs", file ?? ""), "utf8")).toContain(
        "Goal: ship it",
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("saves nothing by default", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "sypi-handoff-"));
    try {
      const runtime = new FakeHandoff();
      const m = await mount(runtime);
      m.app.set((state) => ({ ...state, runtime: { ...state.runtime, workspace } }) as never);
      await m.actions.run(SESSION_HANDOFF);
      await m.settle();
      await m.press("Start new session");
      await eventually(() => expect(runtime.sent).toHaveLength(1));
      expect(readdirSync(workspace)).toEqual([]);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
