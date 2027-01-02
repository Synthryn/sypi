import { describe, expect, it } from "vitest";
import { INSTRUCTIONS, openPage, row } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

const stored: readonly (readonly [string, string])[] = [
  ["a literal backslash-n", "print the \\n marker"],
  ["two literal backslashes and an n", "print the \\\\n marker"],
  ["a trailing backslash", "ends with \\"],
  ["a Windows path", "Build in C:\\new and C:\\tmp\\notes."],
  ["real line breaks", "One.\nTwo.\n\nThree."],
  ["a mix", "Use \\n in C:\\new\\\nthen\n\\\\n and \\"],
];

describe("instructions in the one-line field", () => {
  it.each(stored)("keeps %s when the row is opened and confirmed", async (_name, text) => {
    const admin = testAdmin();
    await admin.editor.open("main");
    await admin.editor.setInstructions("main", text);
    await admin.editor.save("main");
    const m = await mountProfiles(admin);
    await openPage(m);
    await row(m, INSTRUCTIONS);
    await m.keys("{Enter}");
    await m.keys("{Enter}");
    const opened = await admin.editor.open("main");
    expect(opened.ok && opened.draft.instructions).toBe(text);
    expect(m.frame()).not.toContain("unsaved");
  });

  it("keeps a typed backslash before another letter as typed", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await row(m, INSTRUCTIONS);
    await m.keys("{Enter}");
    await m.keys(" See C:\\temp\\q\\");
    await m.keys("{Enter}");
    const opened = await m.admin.editor.open("main");
    expect(opened.ok && opened.draft.instructions).toBe("Be brief. See C:\\temp\\q\\");
  });
});
