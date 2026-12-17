import { describe, expect, it } from "vitest";

import { reviewAction } from "../../../../packages/runtime/src/commands/command-review-input.ts";

const action = (argv: string[]) =>
  reviewAction({ executable: "npm", argv, cwd: "/work", environment: {} } as never);

describe("reviewAction argv redaction", () => {
  it("keeps a positional word like `auth` visible", () => {
    const out = action(["test", "--", "auth"]);
    expect(out.redacted).toBe(false);
    expect(out.action.argv).toEqual(["test", "--", "auth"]);
  });

  it("redacts the value after a real credential flag", () => {
    const out = action(["login", "--token", "abc", "--api-key=xyz"]);
    expect(out.redacted).toBe(true);
    expect(out.action.argv).toEqual(["login", "--token", "[redacted]", "--api-key=[redacted]"]);
  });
});
