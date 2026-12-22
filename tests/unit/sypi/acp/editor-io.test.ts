import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { syncWrite } from "../../../../apps/sypi/src/acp/write-sync.ts";
import { start } from "../headless/harness.ts";
import { allow, editor, init, newSession, words, type Permission } from "./editor.ts";

/** What the runtime told the model a tool returned in the last request. */
const toolResult = (bodies: string[]): string => {
  const messages = (JSON.parse(bodies.at(-1) ?? "{}") as { messages: Record<string, unknown>[] })
    .messages;
  return JSON.stringify(messages.filter((m) => m["role"] === "tool").at(-1)?.["content"]);
};

const missing = (): string => {
  throw new Error("not open in the editor");
};

const prompt = (e: Awaited<ReturnType<typeof editor>>, sessionId: string) =>
  e.call("session/prompt", { sessionId, prompt: words("please write it") });

describe("sypi --acp: files the agent writes", () => {
  it("sends the written file to the editor once the runtime has written it", async () => {
    const runtime = await start({ files: true });
    const e = await editor(runtime, { fs: missing, write: true, permission: allow });
    await init(e, true, true);
    await prompt(e, await newSession(e));
    const file = join(e.workspace(), "made.txt");
    expect(readFileSync(file, "utf8")).toBe("FROM THE AGENT");
    expect(e.writes).toEqual([{ path: file, content: "FROM THE AGENT" }]);
    await e.close();
  }, 60_000);

  it("leaves the editor alone without the capability, with a buffer of its own, or when turned off", async () => {
    const runtime = await start({ files: true });
    const noWrite = await editor(runtime, { fs: missing, write: true, permission: allow });
    await init(noWrite, true, false);
    await prompt(noWrite, await newSession(noWrite));
    expect(existsSync(join(noWrite.workspace(), "made.txt"))).toBe(true);
    expect(noWrite.writes).toEqual([]);
    await noWrite.close();

    const unsaved = await editor(await start({ files: true }), {
      fs: () => "UNSAVED EDITS",
      write: true,
      permission: allow,
    });
    await init(unsaved, true, true);
    await prompt(unsaved, await newSession(unsaved));
    expect(unsaved.writes).toEqual([]);
    await unsaved.close();

    const noRead = await editor(await start({ files: true }), { write: true, permission: allow });
    await init(noRead, false, true);
    await prompt(noRead, await newSession(noRead));
    expect(noRead.writes).toEqual([]);
    await noRead.close();
  }, 90_000);
});

const changed = async (buffer: string) => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-sync-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.txt");
  writeFileSync(file, "NEW");
  const writes: string[] = [];
  const wrote = await syncWrite(file, "OLD", {
    read: () => Promise.resolve(buffer),
    write: (_path, content) => {
      writes.push(content);
      return Promise.resolve();
    },
  });
  return { wrote, writes };
};

describe("sypi --acp: syncing an edited file", () => {
  it("replaces a buffer that still holds the old text, and only that", async () => {
    expect(await changed("OLD")).toEqual({ wrote: true, writes: ["NEW"] });
    expect(await changed("OLD plus my typing")).toEqual({ wrote: false, writes: [] });
    expect(await changed("NEW")).toEqual({ wrote: false, writes: [] });
  });
});

const asked = (pick: (names: string[], title: string) => string | undefined): Permission => {
  return (p) => {
    const title = (p["toolCall"] as { title: string }).title;
    const options = p["options"] as { optionId: string; name: string }[];
    const chosen = pick(
      options.map((o) => o.name),
      title,
    );
    const option = options.find((o) => o.name === chosen);
    return option === undefined
      ? { outcome: { outcome: "cancelled" } }
      : { outcome: { outcome: "selected", optionId: option.optionId } };
  };
};

describe("sypi --acp: questions the agent asks", () => {
  it("offers the choices and tells the agent which one was picked", async () => {
    const runtime = await start();
    const e = await editor(runtime, { permission: asked(() => "teal") });
    await init(e);
    await e.call("session/prompt", {
      sessionId: await newSession(e),
      prompt: words("please ask me"),
    });
    expect(e.permissions).toHaveLength(1);
    expect(e.permissions[0]).toMatchObject({
      toolCall: { title: "Which colour?" },
      options: [{ name: "crimson" }, { name: "teal" }, { name: "Skip" }],
    });
    const picked = toolResult(runtime.bodies);
    expect(picked).toContain("teal");
    expect(picked).not.toContain("crimson");
    await e.close();
  }, 60_000);

  it("skips a question the editor dismisses or skips", async () => {
    const runtime = await start();
    for (const choose of [() => undefined, () => "Skip"]) {
      const e = await editor(runtime, { permission: asked(choose) });
      await init(e);
      expect(
        await e.call("session/prompt", {
          sessionId: await newSession(e),
          prompt: words("please ask me"),
        }),
      ).toEqual({ stopReason: "end_turn" });
      expect(e.permissions).toHaveLength(1);
      const result = toolResult(runtime.bodies);
      expect(result).not.toContain("teal");
      expect(result).toMatch(/skip/iu);
      await e.close();
    }
  }, 90_000);

  it("asks about each option of a multiple-choice question", async () => {
    const runtime = await start();
    const e = await editor(runtime, {
      permission: asked((_names, title) => (title.includes("crimson") ? "Yes" : "No")),
    });
    await init(e);
    await e.call("session/prompt", {
      sessionId: await newSession(e),
      prompt: words("please ask me, pick many"),
    });
    expect(e.permissions).toHaveLength(2);
    const result = toolResult(runtime.bodies);
    expect(result).toContain("crimson");
    expect(result).not.toContain("teal");
    await e.close();
  }, 60_000);
});
