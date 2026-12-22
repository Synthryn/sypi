import { describe, expect, it, onTestFinished } from "vitest";
import { askQuestion, pluginNotice, type AskEvent } from "../../../../apps/sypi/src/acp/ask.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncWrite, writeSyncer } from "../../../../apps/sypi/src/acp/write-sync.ts";
import type { ClientStore } from "../../../../apps/sypi/src/state/client-store.ts";

const multiple: AskEvent = {
  type: "ask_request",
  askId: "a1",
  question: "Which?",
  mode: "multiple",
  options: ["one", "two", "three"],
};
const yes = { outcome: { outcome: "selected", optionId: "yes" } };

describe("sypi --acp: multiple-choice questions", () => {
  it("stops asking about the remaining options once cancelled", async () => {
    let sent = 0;
    let stopped = false;
    const answer = await askQuestion(
      "s",
      multiple,
      async () => {
        sent += 1;
        stopped = true;
        return yes;
      },
      () => stopped,
    );
    expect(answer).toBeNull();
    expect(sent).toBe(1);
  });

  it("asks about every option when not cancelled", async () => {
    let sent = 0;
    const answer = await askQuestion("s", multiple, async () => {
      sent += 1;
      return yes;
    });
    expect(sent).toBe(3);
    expect(answer?.selected).toEqual(["one", "two", "three"]);
  });
});

describe("sypi --acp: SyPi's own question for a plugin", () => {
  const question: AskEvent = {
    type: "ask_request",
    askId: "p1",
    question:
      "Notes has permission only in /a. Give it permission in every folder?\nIt may use: fs.read.",
    mode: "single",
    options: ["Give it permission", "Don't allow"],
  };
  const permission: AskEvent = { ...question, origin: { id: "notes", origin: "user" } };

  it("tells the editor where to answer instead of skipping it silently", () => {
    expect(pluginNotice(permission)).toEqual({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: "[sypi] Notes has permission only in /a. Give it permission in every folder? Not answered here; open SyPi in this folder to answer.",
      },
    });
  });

  it("adds nothing for the model's own question", () => {
    expect(pluginNotice(question)).toBeUndefined();
  });
});

const files = (reads: string[]) => {
  const written: string[] = [];
  return {
    written,
    editor: {
      read: async () => reads.shift() ?? "",
      write: async (_path: string, content: string) => void written.push(content),
    },
  };
};

describe("sypi --acp: syncing a write to the editor", () => {
  it("leaves a buffer typed in between the read and the write alone", async () => {
    const { editor, written } = files(["OLD", "OLD typed"]);
    expect(await syncWrite(import.meta.filename, "OLD", editor)).toBe(false);
    expect(written).toEqual([]);
  });

  it("writes when the buffer is unchanged across both reads", async () => {
    const { editor, written } = files(["OLD", "OLD"]);
    expect(await syncWrite(import.meta.filename, "OLD", editor)).toBe(true);
    expect(written).toHaveLength(1);
  });
});

describe("sypi --acp: calls that never finish", () => {
  const run = (stopped: boolean) => async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-acp-sync-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "a.txt");
    writeFileSync(file, "OLD");
    const client = {
      get: () => ({ entities: { toolCalls: { c1: { name: "write" } } } }),
    } as unknown as ClientStore;
    const { editor, written } = files(["OLD", "OLD"]);
    const sync = writeSyncer(client, dir, editor);
    sync.before("c1", file);
    writeFileSync(file, "NEW");
    // The run ends while the call is open; a late finish for it must not reach the editor.
    if (stopped) sync.clear();
    await sync.finished({ type: "tool_finished", id: "c1", status: "done" } as never);
    return written;
  };

  it("forgets a call the run stopped before it finished", async () => {
    expect(await run(true)()).toEqual([]);
  });

  it("syncs a call that finishes while the run is live", async () => {
    expect(await run(false)()).toEqual(["NEW"]);
  });
});
