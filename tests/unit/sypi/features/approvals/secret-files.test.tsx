import { describe, expect, it } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { EDIT, mount } from "./harness.tsx";

const BEFORE = "HOST=db.internal\nNEIGHBOUR=plainvalue42\nMODE=dev\nPORT=5432\n";
const AFTER = BEFORE.replace("MODE=dev", "MODE=prod");

const ask = (path: string): ApprovalDetail => ({
  ...EDIT,
  arguments: `path: ${path}`,
  diff: changePreview(path, BEFORE, AFTER) ?? { patch: "", added: 0, removed: 0, truncated: false },
});

async function frameFor(
  path: string,
  settings: Record<string, Record<string, unknown>> = {},
): Promise<string> {
  const t = await mount(settings);
  try {
    await t.ask("a1", ask(path));
    // A masked change is opened in full before it can be allowed; the button gives its row back.
    const shut = t.view.queryByText("Show all");
    if (shut !== null) await t.view.user.press(shut);
    return t.view.frame();
  } finally {
    await t.view.unmount();
  }
}

describe("approval dock diff of a secret file", () => {
  it("keeps every key and masks the changed and the neighbouring context values", async () => {
    const frame = await frameFor(".env", { approvals: { redactMask: "<hidden>" } });
    expect(frame).toContain("NEIGHBOUR=<hidden>");
    expect(frame).toContain("- MODE=<hidden>");
    expect(frame).toContain("+ MODE=<hidden>");
    for (const value of ["plainvalue42", "db.internal", "prod", "5432"])
      expect(frame).not.toContain(value);
  });

  it("shows the same change in a file outside the secret globs as written", async () => {
    const frame = await frameFor("config.ini");
    expect(frame).toContain("NEIGHBOUR=plainvalue42");
    expect(frame).toContain("+ MODE=prod");
  });

  it("follows the secret-file globs the user sets", async () => {
    const own = { redaction: { secretFiles: ["*.ini"] } };
    const masked = await frameFor("config.ini", own);
    expect(masked).toContain("NEIGHBOUR=");
    expect(masked).not.toContain("plainvalue42");
    expect(await frameFor(".env", own)).toContain("NEIGHBOUR=plainvalue42");
  });

  it("shows the text as written when the display surface is switched off", async () => {
    expect(await frameFor(".env", { redaction: { display: false } })).toContain("plainvalue42");
  });
});
