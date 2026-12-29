import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import {
  editorProgram,
  startEdit,
} from "../../../../../apps/sypi/src/features/draft-editor/model.ts";

describe("the editor the draft opens in", () => {
  it("is $VISUAL, then $EDITOR, split into program and arguments", () => {
    expect(editorProgram({ VISUAL: "code --wait", EDITOR: "vi" })).toEqual({
      command: "code",
      args: ["--wait"],
    });
    expect(editorProgram({ EDITOR: "nano" })).toEqual({ command: "nano", args: [] });
    expect(editorProgram({ VISUAL: "  ", EDITOR: "nano" })).toEqual({ command: "nano", args: [] });
    expect(editorProgram({})).toBeUndefined();
  });

  it("hands the draft over in a file and gives back what the editor left", () => {
    const edit = startEdit("first draft\nline two", process.cwd(), {
      EDITOR: "node",
      PATH: dirname(process.execPath),
    });
    if (typeof edit === "string") throw new Error(edit);
    try {
      expect(readFileSync(edit.file, "utf8")).toBe("first draft\nline two");
      writeFileSync(edit.file, "second draft\nline two\n");
      expect(edit.result()).toBe("second draft\nline two");
    } finally {
      edit.dispose();
    }
  });

  it("says what to set when there is no editor, or the program is missing", () => {
    expect(startEdit("x", process.cwd(), {})).toMatch(/\$VISUAL or \$EDITOR/u);
    expect(startEdit("x", process.cwd(), { EDITOR: "no-such-editor-here", PATH: "/bin" })).toMatch(
      /no-such-editor-here was not found/u,
    );
  });
});
