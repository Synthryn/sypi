import { TerminalAppError } from "@sytui/host-node";
import { describe, expect, it } from "vitest";
import { adaptPublicFailure } from "../src/error-boundary.ts";

describe("terminal error provenance", () => {
  it("rejects an exact prototype-and-field lookalike", () => {
    const forged = new Error("private host failure");
    Object.setPrototypeOf(forged, TerminalAppError.prototype);
    Object.assign(forged, {
      name: "TerminalAppError",
      code: "SYTUI_APP_RENDER_FAILURE",
      expected: "a valid rendered frame",
      received: "Authorization: Bearer private-secret",
      remedy: "retry",
    });

    const adapted = adaptPublicFailure(forged);
    expect(adapted).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
      redacted: true,
    });
    expect(JSON.stringify(adapted)).not.toContain("private-secret");
  });

  it("recognizes only host-constructed errors for closed summaries", () => {
    const source = new TerminalAppError(
      "SYTUI_APP_RENDER_FAILURE",
      "private expected",
      "private received",
      "private remedy",
    );

    expect(adaptPublicFailure(source)).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      message: "terminal app render failed",
      redacted: true,
    });
  });
});
