import { describe, expect, it } from "vitest";
import { SytuiAppError, formatSytuiError, isSytuiError, type SytuiError } from "../src/errors.ts";

describe("sytui public errors", () => {
  it("exposes a frozen, serializable error shape", () => {
    const error = new SytuiAppError({
      code: "SYTUI_APP_FAILURE",
      message: "the source failed to render",
      remedy: "fix the source render callback",
      cause: new Error("private host details"),
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("SytuiAppError");
    expect(error).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "the source failed to render",
      remedy: "fix the source render callback",
      cause: "private host details",
      redacted: true,
    });
    expect(Object.isFrozen(error)).toBe(true);
    expect(Object.hasOwn(error, "cause")).toBe(true);
    expect(isSytuiError(error)).toBe(true);

    const serialized: unknown = JSON.parse(JSON.stringify(error));
    expect(serialized).toEqual({
      code: "SYTUI_APP_FAILURE",
      message: "the source failed to render",
      remedy: "fix the source render callback",
      cause: "private host details",
      redacted: true,
    });
    expect(isSytuiError(serialized)).toBe(true);
  });

  it("accepts the positional construction form", () => {
    const error = new SytuiAppError(
      "SYTUI_APP_INVALID_STATE",
      "the app is already closed",
      "create a new app before starting it",
      "private lifecycle detail",
    );

    expect(error).toMatchObject({
      cause: "private lifecycle detail",
      code: "SYTUI_APP_INVALID_STATE",
    });
    expect(formatSytuiError(error)).toBe(
      "SYTUI_APP_INVALID_STATE: the app is already closed — create a new app before starting it",
    );
  });

  it("keeps positional causes bounded and equal across JSON serialization", () => {
    const error = new SytuiAppError(
      "SYTUI_APP_FAILURE",
      "the source failed to render",
      "repair the source render callback",
      new Error("x".repeat(1_000)),
    );
    const json = error.toJSON();

    expect(error.cause).toBe("<text:length=1000>");
    expect(json.cause).toBe(error.cause);
    expect(JSON.parse(JSON.stringify(error))).toEqual(json);
    expect(JSON.stringify(error)).not.toContain("x".repeat(257));
  });

  it("redacts secrets, terminal controls, and oversized diagnostics", () => {
    const secret = new SytuiAppError(
      "SYTUI_APP_FAILURE",
      "request failed with Bearer sk-ant-api-key",
      "retry with a valid credential",
    );
    expect(secret.message).toBe("<redacted>");
    expect(formatSytuiError(secret)).not.toContain("sk-ant-api-key");

    const controls = new SytuiAppError("SYTUI_APP_FAILURE", "line\nnext\u001b[31m");
    expect(controls.message).toBe("line�next");

    const long = new SytuiAppError("SYTUI_APP_FAILURE", "x".repeat(1_000));
    expect(long.message).toBe("<text:length=1000>");
    expect(formatSytuiError(long).length).toBeLessThan(400);
  });

  it("guards only the marked public shape", () => {
    const serialized: SytuiError = {
      code: "SYTUI_INPUT_FAILURE",
      message: "invalid input",
      remedy: "send a supported key",
      redacted: true,
    };
    expect(isSytuiError(serialized)).toBe(true);
    expect(isSytuiError({ ...serialized, redacted: false })).toBe(false);
    expect(isSytuiError({ code: "SYTUI_APP_FAILURE", message: "raw", remedy: "retry" })).toBe(
      false,
    );
    expect(
      isSytuiError({
        ...serialized,
        message: "password=hunter2",
      }),
    ).toBe(false);
  });

  it("formats unknown failures with a bounded safe fallback", () => {
    expect(formatSytuiError(new Error("password=hunter2"))).toBe(
      "SYTUI_UNKNOWN_ERROR: <redacted> — review the application error and try again",
    );
    expect(formatSytuiError({ reason: "not an error" })).toBe(
      "SYTUI_UNKNOWN_ERROR: unexpected application failure — review the application error and try again",
    );
  });
});
