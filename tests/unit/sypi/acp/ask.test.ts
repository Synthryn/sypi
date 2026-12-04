import { describe, expect, it } from "vitest";
import { askQuestion, type AskEvent } from "../../../../apps/sypi/src/acp/ask.ts";
import { syncWrite } from "../../../../apps/sypi/src/acp/write-sync.ts";

const multiple: AskEvent = {
  type: "ask_request",
  askId: "a1",
  question: "Which?",
  mode: "multiple",
  options: ["one", "two", "three"],
};
const yes = { outcome: { outcome: "selected", optionId: "yes" } };

describe("sypi acp: multiple-choice questions", () => {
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

describe("sypi acp: syncing a write to the editor", () => {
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
