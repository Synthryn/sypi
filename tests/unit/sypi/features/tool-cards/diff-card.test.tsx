import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { mount, rowWith, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

describe("edit cards", () => {
  it("draws an edit as a diff from old and new text, and from a plain replacement", async () => {
    const m = await mount([
      {
        id: "c1",
        name: "edit",
        input: JSON.stringify({
          path: "src/app.ts",
          oldText: "const a = 1;",
          newText: "const a = 2;",
        }),
        ok: true,
      },
      {
        id: "c2",
        name: "edit",
        input: JSON.stringify({
          path: "b.ts",
          expectedRevision: "sha256:x",
          replacement: "export {};\n",
        }),
        ok: true,
      },
    ]);
    expect(m.view.frame()).toContain("const a = 1;");
    expect(m.view.frame()).toContain("const a = 2;");
    expect(m.view.frame()).toContain("export {};");
  });

  it("draws an edit side by side when the diff layout setting is split", async () => {
    const edit = {
      id: "c1",
      name: "edit",
      input: JSON.stringify({ path: "a.ts", oldText: "const a = 1;", newText: "const a = 2;" }),
      ok: true,
    };
    const m = await mount([edit], { tools: { diffMode: "split" } });
    expect(rowWith(m.view.frame(), "const a = 1;")).toContain("const a = 2;");
  });

  it.each([
    ["a unified diff", "@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;\n"],
    [
      "search/replace blocks",
      "<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 2;\n>>>>>>> REPLACE",
    ],
    ["anchored line edits", "replace 1#abc\n+const a = 2;"],
  ])("draws the change an edit states as %s", async (_format, replacement) => {
    const m = await mount([
      {
        id: "c1",
        name: "edit",
        input: JSON.stringify({ path: "a.ts", expectedRevision: "sha256:x", replacement }),
        ok: true,
      },
    ]);
    expect(m.view.frame()).toContain("const a = 2;");
    expect(m.view.frame()).not.toContain("<<<<<<<");
  });
});

describe("an edit whose diff was not kept", () => {
  it("shows the summary the runtime kept, not an empty diff", async () => {
    const m = await mount([
      {
        id: "c1",
        name: "edit",
        input: JSON.stringify({ path: "greet.ts" }),
        output: "greet.ts \u00b7 +4 / -0 \u00b7 collapsed diff",
        ok: true,
      },
    ]);
    expect(m.view.frame()).toContain("+4 / -0");
    expect(m.view.frame()).not.toContain("No changes");
  });
});

describe("secret masking in cards", () => {
  const edit = {
    id: "c1",
    name: "edit",
    input: JSON.stringify({
      path: ".env",
      oldText: "TOKEN=old-secret-value",
      newText: "TOKEN=new-secret-value",
    }),
    ok: true,
  };

  it("masks a credential in the drawn diff with the user's mask and leaves the other lines", async () => {
    const m = await mount([edit], { approvals: { redactMask: "<hidden>" } });
    const frame = m.view.frame();
    expect(frame.split("TOKEN=<hidden>")).toHaveLength(3);
    expect(frame).not.toContain("secret-value");
  });

  it("masks a credential in a command line and its output", async () => {
    const m = await mount([
      {
        id: "c2",
        name: "bash",
        input: JSON.stringify({ command: "echo TOKEN=cli-secret-value" }),
        output: "Authorization: Bearer abcdefgh12345\nplain line",
        ok: true,
      },
    ]);
    const frame = m.view.frame();
    expect(frame).not.toContain("cli-secret-value");
    expect(frame).not.toContain("abcdefgh12345");
    expect(frame).toContain("plain line");
  });

  it("shows the text as written when the display surface is switched off", async () => {
    const m = await mount([edit], { redaction: { display: false } });
    expect(m.view.frame()).toContain("TOKEN=new-secret-value");
  });
});

describe("copying a diff", () => {
  const copied: string[] = [];
  beforeEach(() => {
    copied.length = 0;
    copySink.current = (text) => void copied.push(text);
  });
  afterEach(() => {
    copySink.current = undefined;
  });
  const edit = {
    id: "c1",
    name: "edit",
    input: JSON.stringify({ path: "a.ts", oldText: "const a = 1;", newText: "const a = 2;" }),
    ok: true,
  };

  it("copies the whole patch from the button, under the user's label", async () => {
    const m = await mount([edit], { diff: { copyLabel: "yank patch" } });
    await m.view.user.press(m.view.getByRole("button", { name: "yank patch" }));
    expect(copied).toEqual(["-const a = 1;\n+const a = 2;"]);
  });

  it("leaves the button out when the label is empty", async () => {
    const m = await mount([edit], { diff: { copyLabel: "" }, copy: { hunk: "" } });
    expect(m.view.frame()).not.toContain("copy diff");
    expect(m.view.queryByRole("button", { name: /copy|yank/u })).toBeNull();
  });

  const twoHunks = {
    id: "c2",
    name: "edit",
    input: JSON.stringify({
      path: "a.ts",
      diff: "@@ -1,2 +1,2 @@\n keep\n-old one\n+new one\n@@ -20,1 +20,2 @@\n-old two\n+new two\n+tail",
    }),
    ok: true,
  };

  it("copies only the chosen hunk's new text, without markers or the other hunks", async () => {
    const m = await mount([twoHunks], { copy: { hunk: "copy hunk {n}" } });
    await m.view.user.press(m.view.getByRole("button", { name: "copy hunk 2" }));
    await m.view.user.press(m.view.getByRole("button", { name: "copy hunk 1" }));
    expect(copied).toEqual(["new two\ntail", "keep\nnew one"]);
  });

  it("names the hunk buttons from the setting and hides them when it is empty", async () => {
    const named = await mount([twoHunks], { copy: { hunk: "yank #{n}" } });
    expect(named.view.getByRole("button", { name: "yank #2" })).toBeDefined();
    await unmountCards();
    const hidden = await mount([twoHunks], { copy: { hunk: "" } });
    expect(hidden.view.queryByRole("button", { name: /hunk|yank/u })).toBeNull();
  });
});
