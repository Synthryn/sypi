import { describe, expect, it } from "vitest";

import { causeCode, errorRecord } from "../src/component-renderer-errors.ts";

describe("component renderer error boundaries", () => {
  it("keeps typed fields while redacting secret-shaped thrown errors", () => {
    const secret = "password=fixture-only-value sk_fixture_0123456789";
    const cause = new Error(secret, { cause: { accessToken: secret } });
    const error = errorRecord(
      "component-test-interaction-failed",
      "user.dispatch",
      ["a handled interaction"],
      [causeCode(cause)],
      "repair the semantic interaction route and retry the event",
      cause,
    );

    expect(error).toMatchObject({
      code: "component-test-interaction-failed",
      remedy: "repair the semantic interaction route and retry the event",
      cause: { kind: "error", message: null, name: "Error", redacted: true },
      received: ["Error"],
    });
    expect(JSON.stringify(error)).not.toContain(secret);
  });

  it("does not retain oversized messages or untrusted error names", () => {
    const message = "x".repeat(1_000_000);
    const cause = new Error(message);
    cause.name = `secret=${message}`;
    const error = errorRecord(
      "component-test-render-failed",
      "render.scheduled",
      ["a render that completes"],
      [causeCode(cause)],
      "repair the component before retrying the render",
      cause,
    );
    const serialized = JSON.stringify(error);

    expect(error.cause).toMatchObject({ kind: "error", message: null, name: "Error" });
    expect(causeCode(cause)).toBe("Error");
    expect(serialized).not.toContain(message);
    expect(serialized.length).toBeLessThan(1_024);
  });

  it("retains an allowlisted typed action cause without its message", () => {
    const cause = new Error("no handler details");
    cause.name = "ComponentTestActionHandlerMissing";
    const error = errorRecord(
      "component-test-interaction-failed",
      "user.dispatch",
      ["a registered semantic action handler"],
      ["button.activate"],
      'register the command in actions or set actionPolicy to "allow-unmanaged"',
      cause,
    );

    expect(error.cause).toMatchObject({
      kind: "error",
      message: null,
      name: "ComponentTestActionHandlerMissing",
      redacted: true,
    });
    expect(JSON.stringify(error)).not.toContain("no handler details");
  });
});
