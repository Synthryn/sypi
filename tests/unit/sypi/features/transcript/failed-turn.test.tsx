import { afterEach, describe, expect, it } from "vitest";
import {
  BLOCKED_SESSION_TITLE,
  INTERRUPTED_TURN_TITLE,
  OUTCOME_UNKNOWN_TITLE,
  REQUEST_REFUSED_TITLE,
  TURN_LIMIT_TITLE,
} from "../../../../../packages/protocol/src/blocked-session.ts";
import {
  createRuntimeAdapter,
  type RuntimeEntry,
} from "../../../../../apps/sypi/src/runtime/adapter.ts";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

const S = "s1";
let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
const sent: string[] = [];
const copied: string[] = [];
copySink.current = (text) => void copied.push(text);

const entry = (id: string, fields: Partial<RuntimeEntry>): RuntimeEntry => ({
  id,
  kind: "assistant",
  status: "completed",
  content: "",
  ...fields,
});

/** What the runtime view looks like around one failed turn. */
const view = (entries: readonly RuntimeEntry[]) =>
  ({
    profile: { id: "p", label: "Default" },
    projection: { identity: { sessionId: S }, submissions: [], waitingApprovals: [], recent: [] },
    transcript: entries,
  }) as never;

async function failedTurn(
  reason: Partial<RuntimeEntry>,
  settings = {},
  tools: boolean | Partial<RuntimeEntry> = false,
  after: readonly RuntimeEntry[] = [],
) {
  const m = await mountFeature(transcriptFeature, ["transcript"], {
    settings,
    columns: 100,
    before: ({ actions }) => {
      actions.register({
        id: "session.send",
        title: "Send",
        run: (text) => void sent.push(text ?? ""),
      });
      actions.register({ id: "session.new", title: "New", run: () => void sent.push("<new>") });
      actions.register({ id: "session.fork", title: "Fork", run: () => void sent.push("<fork>") });
    },
  });
  mounted = m;
  sent.length = 0;
  copied.length = 0;
  m.client.switchSession(S);
  createRuntimeAdapter(m.client).ingest(
    view([
      entry("user-1", { kind: "user", content: "build the thing" }),
      ...(tools === false
        ? []
        : [
            entry("tool-1", {
              kind: "tool",
              tool: "bash",
              content: "done",
              ...(tools === true ? {} : tools),
            }),
          ]),
      entry("assistant-1", {
        status: "failed",
        content: "Provider request failed or saved context was incompatible.",
        ...reason,
      }),
      ...after,
    ]),
  );
  m.client.flush();
  await m.settle();
  return m;
}

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("a failed turn", () => {
  it("keeps the text it had formatted", async () => {
    const m = await failedTurn({ content: "## Plan\n\nsome text", reason: "429 rate limit" });
    expect(m.view.frame()).toContain("Plan");
    expect(m.view.frame()).not.toContain("## Plan");
  });

  it("is an error card with the provider's reason, not a plain reply", async () => {
    const m = await failedTurn({ error: "429 rate limit exceeded" });
    const frame = m.view.frame();
    expect(frame).toContain("Request failed");
    expect(frame).toContain("429 rate limit exceeded");
    expect(frame).not.toContain("saved context was incompatible");
    expect(frame).toContain("Retry");
    expect(frame).toContain("Copy details");
  });

  it("a plain provider failure says nothing was changed and that Retry is safe", async () => {
    const m = await failedTurn({
      content:
        "Operation outcome unknown. No automatic replay was attempted.\nReason: 429 rate limit exceeded",
    });
    const frame = m.view.frame().replace(/\s+/gu, " ");
    expect(frame).toContain(
      "The request failed: 429 rate limit exceeded. Nothing was changed, so it is safe to send it again.",
    );
    expect(frame).not.toContain("outcome unknown");
  });

  it("keeps the precise wording when tools ran and their effects may be unknown", async () => {
    const m = await failedTurn(
      {
        content:
          "Operation outcome unknown. No automatic replay was attempted.\nReason: 429 rate limit exceeded",
      },
      {},
      true,
    );
    const frame = m.view.frame().replace(/\s+/gu, " ");
    expect(frame).toContain("Operation outcome unknown. No automatic replay was attempted.");
    expect(frame).not.toContain("Nothing was changed");
  });

  it("a tool with an unknown outcome offers Fork and a new session, not a Retry the session would refuse", async () => {
    const m = await failedTurn(
      {
        title: OUTCOME_UNKNOWN_TITLE,
        content: "Operation outcome unknown. No automatic replay was attempted.",
      },
      {},
      true,
    );
    const frame = m.view.frame();
    expect(frame).toContain("Operation outcome unknown");
    expect(frame).not.toContain("Retry");
    await m.view.user.press(m.view.getByRole("button", { name: "Start new session" }));
    await m.view.user.press(m.view.getByRole("button", { name: "Fork from last good message" }));
    expect(sent).toEqual(["<new>", "<fork>"]);
  });

  it("takes the plain failure wording from the settings", async () => {
    const m = await failedTurn({ error: "boom" });
    m.config.set(configWith({ failures: { plain: "Could not finish: {reason}" } }));
    await m.settle();
    expect(m.view.frame()).toContain("Could not finish: boom");
  });

  it("falls back to the saved text when the runtime gave no reason", async () => {
    const m = await failedTurn({});
    expect(m.view.frame()).toContain("saved context was incompatible");
    expect(m.view.frame()).toContain("Request failed");
  });

  it("Retry sends the request it answers again, and Copy details copies the reason", async () => {
    const m = await failedTurn({ reason: "overloaded" });
    await m.view.user.press(m.view.getByRole("button", { name: "Retry" }));
    expect(sent).toEqual(["build the thing"]);
    await m.view.user.press(m.view.getByRole("button", { name: "Copy details" }));
    expect(copied).toEqual(["overloaded"]);
  });

  it("takes its words from the settings as they change", async () => {
    const m = await failedTurn({ error: "boom" });
    m.config.set(
      configWith({
        transcript: { failedTitle: "Oops", retryLabel: "Again", copyDetailsLabel: "" },
      }),
    );
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("Oops");
    expect(frame).toContain("Again");
    expect(frame).not.toContain("Copy details");
  });

  it("a turn that used its request budget offers Continue, which sends the continue message", async () => {
    const m = await failedTurn({ title: TURN_LIMIT_TITLE, content: "Hit the limit." });
    const frame = m.view.frame();
    expect(frame).toContain("Paused at the request limit");
    expect(frame).not.toContain("Request failed");
    expect(frame).not.toContain("Retry");
    await m.view.user.press(m.view.getByRole("button", { name: "Continue" }));
    expect(sent).toEqual(["Continue."]);
  });

  it("a turn a crash cut off offers to continue, naming calls with no result as unknown, only when pressed", async () => {
    const m = await failedTurn(
      { title: INTERRUPTED_TURN_TITLE, content: "No terminal view was saved." },
      {},
      {
        status: "unknown",
        title: "call-7",
        tool: "bash",
        content: "Tool result · outcome unknown",
      },
    );
    expect(m.view.frame()).toContain("Interrupted by a crash");
    expect(m.view.frame()).not.toContain("Retry");
    expect(sent).toEqual([]);
    await m.view.user.press(m.view.getByRole("button", { name: "Continue the interrupted turn" }));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("interrupted by a crash");
    expect(sent[0]).toContain("no recorded result");
    expect(sent[0]).toContain("- bash (");
    expect(sent[0]).toContain("Do not repeat");
  });

  it("a calls-free interrupted turn sends no tool list", async () => {
    const m = await failedTurn({ title: INTERRUPTED_TURN_TITLE, content: "Cut off." });
    await m.view.user.press(m.view.getByRole("button", { name: "Continue the interrupted turn" }));
    expect(sent[0]).not.toContain("no recorded result");
  });

  it("dismissing the offer removes the button and sends nothing", async () => {
    const m = await failedTurn({ title: INTERRUPTED_TURN_TITLE, content: "Cut off." });
    await m.view.user.press(m.view.getByRole("button", { name: "Dismiss" }));
    expect(m.view.frame()).not.toContain("Continue the interrupted turn");
    expect(sent).toEqual([]);
  });

  it("a cut-off turn the session has moved past offers nothing", async () => {
    const m = await failedTurn({ title: INTERRUPTED_TURN_TITLE, content: "Cut off." }, {}, false, [
      entry("assistant-2", { content: "all good" }),
    ]);
    expect(m.view.frame()).not.toContain("Continue the interrupted turn");
  });
  it("words the request-limit card from the settings", async () => {
    const m = await failedTurn(
      { title: TURN_LIMIT_TITLE, content: "Hit the limit." },
      { transcript: { limitTitle: "Budget used", continueLabel: "Keep going" } },
    );
    expect(m.view.frame()).toContain("Budget used");
    expect(m.view.frame()).toContain("Keep going");
  });

  it("a session that cannot continue offers a new session instead of a retry that cannot work", async () => {
    const m = await failedTurn({ title: BLOCKED_SESSION_TITLE, content: "Start a new session." });
    const frame = m.view.frame();
    expect(frame).toContain("This session can't continue");
    expect(frame).not.toContain("Request failed");
    expect(frame).not.toContain("Retry");
    await m.view.user.press(m.view.getByRole("button", { name: "Start new session" }));
    expect(sent).toEqual(["<new>"]);
  });

  it("a request a plugin stopped says who and why, and does not call the session blocked", async () => {
    const m = await failedTurn({
      title: REQUEST_REFUSED_TITLE,
      content: "Stopped by Stream rules: secret-like text in the reply",
    });
    const frame = m.view.frame().replace(/\s+/gu, " ");
    expect(frame).toContain("Request stopped");
    expect(frame).toContain("Stopped by Stream rules: secret-like text in the reply");
    expect(frame).not.toContain("can't continue");
    expect(frame).not.toContain("Start new session");
    expect(frame).toContain("Retry");
    await m.view.user.press(m.view.getByRole("button", { name: "Retry" }));
    expect(sent).toEqual(["build the thing"]);
  });

  it("words the plugin-stopped title from the settings", async () => {
    const m = await failedTurn(
      { title: REQUEST_REFUSED_TITLE, content: "Stopped by Stream rules: nope" },
      { transcript: { refusedTitle: "Held back" } },
    );
    expect(m.view.frame()).toContain("Held back");
  });

  it("a session that cannot continue also offers to fork from its last good message", async () => {
    const m = await failedTurn({ title: BLOCKED_SESSION_TITLE, content: "Start a new session." });
    await m.view.user.press(m.view.getByRole("button", { name: "Fork from last good message" }));
    expect(sent).toEqual(["<fork>"]);
  });

  it("words the fork button from the setting", async () => {
    const m = await failedTurn(
      { title: BLOCKED_SESSION_TITLE, content: "Start a new session." },
      { fork: { blockedLabel: "Branch off" } },
    );
    expect(m.view.frame()).toContain("Branch off");
    expect(m.view.frame()).not.toContain("Fork from last good message");
  });

  it("hides the fork button when its label is empty", async () => {
    const m = await failedTurn(
      { title: BLOCKED_SESSION_TITLE, content: "Start a new session." },
      { fork: { blockedLabel: "" } },
    );
    expect(m.view.frame()).toContain("Start new session");
    expect(m.view.frame()).not.toContain("Fork from");
  });

  it("a completed reply stays a plain bubble", async () => {
    const m = await failedTurn({ status: "completed", content: "all good" });
    expect(m.view.frame()).toContain("all good");
    expect(m.view.frame()).not.toContain("Request failed");
  });
});
