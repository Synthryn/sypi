import { describe, expect, it } from "vitest";
import type { FileRef, RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  parseMentions,
  withMentions,
} from "../../../../../apps/sypi/src/features/composer/mentions.ts";

const FILES = ["src/app.ts", "my file.ts", "notes: draft.md", "README.md"];
const known = (path: string): boolean => FILES.includes(path);
const parse = (text: string) => parseMentions(text, "@", known);

describe("parseMentions", () => {
  it("a file or folder named like a meta kind attaches as a file", () => {
    const files = ["git", "agents/plan.md"];
    const isFile = (path: string): boolean => files.includes(path);
    expect(parseMentions("@git and @agents/plan.md and @agents", "@", isFile)).toEqual([
      { path: "git" },
      { path: "agents/plan.md" },
    ]);
  });

  it("reads a bare path, a line, a line range and a quoted path with spaces", () => {
    expect(parse("see @src/app.ts and @src/app.ts:10-20 or @src/app.ts:7")).toEqual([
      { path: "src/app.ts" },
      { path: "src/app.ts", from: 10, to: 20 },
      { path: "src/app.ts", from: 7 },
    ]);
    expect(parse('compare @"my file.ts":3-9 with @"my file.ts"')).toEqual([
      { path: "my file.ts", from: 3, to: 9 },
      { path: "my file.ts" },
    ]);
  });

  it("leaves people, folders, unknown files and bad ranges as plain text", () => {
    expect(parse("ping @alice about @src/ and @src/missing.ts")).toEqual([]);
    expect(parse("@src/app.ts:0 @src/app.ts:9-3 @src/app.ts:x")).toEqual([]);
  });

  it("only counts a mention that starts a word, and ignores sentence punctuation after it", () => {
    expect(parse("mail me@src/app.ts")).toEqual([]);
    expect(parse("look at @README.md, then @src/app.ts:4-5.")).toEqual([
      { path: "README.md" },
      { path: "src/app.ts", from: 4, to: 5 },
    ]);
  });

  it("prefers a file whose own name has a colon, and lists each reference once", () => {
    expect(parse("@notes: draft.md")).toEqual([]);
    expect(parseMentions('@"notes: draft.md" @"notes: draft.md"', "@", known)).toEqual([
      { path: "notes: draft.md" },
    ]);
  });

  it("follows the configured prefix", () => {
    expect(parseMentions("open #src/app.ts:2 and @src/app.ts", "#", known)).toEqual([
      { path: "src/app.ts", from: 2 },
    ]);
  });
});

class Recorder implements RuntimeControl {
  readonly sent: { text: string; attachments: readonly FileRef[] | undefined }[] = [];
  send(text: string, attachments?: readonly FileRef[]) {
    this.sent.push({ text, attachments });
    return Promise.resolve({ ok: true } as const);
  }
  shell() {
    return Promise.resolve({ ok: true } as const);
  }
  stop() {
    return Promise.resolve({ ok: true } as const);
  }
  approve() {
    return Promise.resolve({ ok: true } as const);
  }
}

describe("withMentions", () => {
  const sources = {
    paths: () => Promise.resolve(["src/", "src/app.ts", "docs/", "docs/x.md"]),
  };
  const setup = (settings: Record<string, Record<string, unknown>> = {}) => {
    const inner = new Recorder();
    const config = createStore(testConfig(settings));
    return { inner, config, control: withMentions(inner, { config, workspace: "/w", sources }) };
  };

  it("sends the listed files a prompt names as references and keeps the text as typed", async () => {
    const { inner, control } = setup();
    await control.send("explain @src/app.ts:1-4 and @src/ and @docs/ please");
    expect(inner.sent).toEqual([
      {
        text: "explain @src/app.ts:1-4 and @src/ and @docs/ please",
        attachments: [{ path: "src/app.ts", from: 1, to: 4 }],
      },
    ]);
  });

  it("follows the live settings: with file mentions off nothing is attached", async () => {
    const { inner, control, config } = setup();
    config.set({ ...config.get(), composer: { ...config.get().composer, fileEnabled: false } });
    await control.send("explain @src/app.ts");
    expect(inner.sent[0]?.attachments).toEqual([]);
  });

  it("follows the live mention cap: only that many files are attached", async () => {
    const { inner, control } = setup({ composer: { maxMentions: 1 } });
    await control.send("@src/app.ts and @docs/x.md");
    expect(inner.sent[0]?.attachments).toEqual([{ path: "src/app.ts" }]);
  });

  it("refuses a prompt with mentions when the files cannot be listed, and sends one without", async () => {
    const inner = new Recorder();
    const control = withMentions(inner, {
      config: createStore(testConfig()),
      workspace: "/w",
      sources: { paths: () => Promise.reject(new Error("EMFILE")) },
    });
    await expect(control.send("explain @src/app.ts")).resolves.toMatchObject({
      ok: false,
      reason: expect.stringContaining("EMFILE") as string,
    });
    await control.send("just text");
    expect(inner.sent).toEqual([{ text: "just text", attachments: [] }]);
  });

  it("passes explicit attachments through untouched", async () => {
    const { inner, control } = setup();
    await control.send("hi @src/app.ts", [{ path: "docs/x.md" }]);
    expect(inner.sent[0]?.attachments).toEqual([{ path: "docs/x.md" }]);
  });
});
