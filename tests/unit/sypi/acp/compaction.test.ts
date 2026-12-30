import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ContextView } from "../../../../apps/sypi/src/runtime/control.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { sse, start } from "../headless/harness.ts";
import { editor, init, newSession, words, type Permission } from "./editor.ts";

type Asked = { toolCall: { title: string }; options: { optionId: string; kind: string }[] };

const home = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-compaction-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const choose =
  (optionId: string): Permission =>
  () => ({ outcome: { outcome: "selected", optionId } });
const never: Permission = () => new Promise<never>(() => undefined);

/** A runtime that asks about compaction as soon as the model is asked, and holds the reply until told. */
async function open(permission: Permission, askQuestions = true) {
  let phase: ContextView["phase"] = "ready";
  let planId = 0;
  const decisions: string[] = [];
  const listeners = new Set<() => void>();
  let release: (() => void) | undefined;
  const runtime = await start({
    fetcher: async () => {
      phase = "awaiting-consent";
      planId += 1;
      const decided = new Promise<void>((resolve) => (release = resolve));
      for (const listener of listeners) listener();
      await decided;
      return sse({ content: "All done." }, "stop");
    },
  });
  const config = join(home, "config.toml");
  writeFileSync(config, `[acp]\naskQuestions = ${askQuestions}\n`);
  const e = await editor(
    {
      ...runtime,
      open: async (...given) => {
        const session = await runtime.open(...given);
        return Object.assign(session, {
          control: Object.assign(session.control, {
            context: () =>
              Promise.resolve({
                phase,
                ratio: null,
                trigger: "conversation-record-limit",
                reason: "",
                requestId: "request",
                summary: undefined,
                replaced: undefined,
                ...(phase === "awaiting-consent" ? { planId: `plan-${planId}` } : {}),
              } satisfies ContextView),
            onContextChanged: (listener: () => void) => {
              listeners.add(listener);
              return () => void listeners.delete(listener);
            },
            decideCompaction: (choice: string) => {
              decisions.push(choice);
              phase = "ready";
              release?.();
              return Promise.resolve({ ok: true as const });
            },
          }),
        });
      },
    },
    { permission, args: ["--config-file", config], env: { SYPI_HOME: home } },
  );
  await init(e);
  const go = async () => {
    const sessionId = await newSession(e);
    return {
      sessionId,
      answer: e.call("session/prompt", { sessionId, prompt: words("go") }),
    };
  };
  return { e, go, decisions, asked: () => e.permissions as unknown as Asked[] };
}

describe("sypi --acp at the compaction question", () => {
  it.each([
    ["Compact", choose("compact"), "once"],
    ["Do not compact", choose("keep"), "decline"],
    ["a dismissed dialog", () => ({ outcome: { outcome: "cancelled" } }), "decline"],
  ] as const)("passes %s on to the runtime, once", async (_, permission, decision) => {
    const t = await open(permission);
    await expect((await t.go()).answer).resolves.toEqual({ stopReason: "end_turn" });
    expect(t.asked()).toHaveLength(1);
    expect(t.asked()[0]?.options.map((option) => option.kind)).toEqual([
      "allow_once",
      "reject_once",
    ]);
    expect(t.decisions).toEqual([decision]);
    await t.e.close();
  });

  it("ends the prompt on a cancel while the question is open, and asks again in the next one", async () => {
    const answers = [never, choose("compact")];
    const t = await open((params) => answers.shift()?.(params));
    const first = await t.go();
    await eventually(() => expect(t.asked()).toHaveLength(1));
    t.e.notify("session/cancel", { sessionId: first.sessionId });
    await expect(first.answer).resolves.toEqual({ stopReason: "cancelled" });
    expect(t.decisions).toEqual(["decline"]);
    await expect((await t.go()).answer).resolves.toEqual({ stopReason: "end_turn" });
    expect(t.decisions).toEqual(["decline", "once"]);
    await t.e.close();
  });

  it("compacts without asking, and says so, when questions to the editor are off", async () => {
    const t = await open(choose("keep"), false);
    await expect((await t.go()).answer).resolves.toEqual({ stopReason: "end_turn" });
    expect(t.asked()).toEqual([]);
    expect(t.decisions).toEqual(["once"]);
    expect(t.e.text()).toContain(
      "compacted the conversation without asking (conversation record limit)",
    );
    await t.e.close();
  });
});
