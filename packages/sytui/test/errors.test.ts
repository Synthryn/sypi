import { describe, expect, it } from "vitest";
import { TerminalAppError } from "@sytui/host-node";
import { adaptPublicFailure } from "../src/error-boundary.ts";
import { SytuiAppError, formatSytuiError, isSytuiError, type SytuiError } from "../src/errors.ts";

function requireSytuiError(value: unknown): SytuiError {
  if (!isSytuiError(value)) throw new Error("expected a public SyTUI error");
  return value;
}

function requireAggregateError(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected an aggregate error");
  return value;
}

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

  it("redacts connection credentials, basic auth, JWTs, and named tokens", () => {
    const diagnostics = [
      "database connection failed: postgres://app_user:super-secret@db.example:5432/app",
      "database connection failed: postgresql://:short@db.example:5432/app",
      "request failed: Authorization: Basic YXBwOnN1cGVyLXNlY3JldA==",
      "request failed: Authorization: Bearer x",
      "request failed: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      "request failed: eyJ.a.b",
      "request failed: X-API-Key: x",
      "request failed: AIza12345678901234567890",
      "request failed: client_secret=super-secret",
    ] as const;

    for (const diagnostic of diagnostics) {
      const error = new SytuiAppError(
        "SYTUI_APP_FAILURE",
        diagnostic,
        "retry with a safe configuration",
        diagnostic,
      );

      expect(error.message).toBe("<redacted>");
      expect(error.cause).toBe("<redacted>");
      expect(formatSytuiError(error)).not.toContain(diagnostic);
      expect(JSON.stringify(error)).not.toContain(diagnostic);
    }
  });

  it("redacts presigned and callback URLs without user-info credentials", () => {
    const diagnostics = [
      "download failed: https://storage.example/object?X-Amz-Signature=private-signature&X-Amz-Date=20260823",
      "authorization failed: https://login.example/callback#access_token=callback-secret",
    ] as const;

    for (const diagnostic of diagnostics) {
      const error = new SytuiAppError("SYTUI_APP_FAILURE", diagnostic);

      expect(error.message).toBe("<redacted>");
      expect(formatSytuiError(error)).not.toContain(diagnostic);
      expect(JSON.stringify(error)).not.toContain(diagnostic);
    }
  });

  it("redacts underscore and hyphen-delimited credential names in messages and causes", () => {
    const diagnostics = [
      "request failed: OPENAI_API_KEY=sk-proj-test-value",
      "request failed: AWS_SECRET_ACCESS_KEY=aws-test-value",
      "request failed: MY_ACCESS_TOKEN=my-test-value",
      "request failed: x-api-key: test-value",
    ] as const;

    for (const diagnostic of diagnostics) {
      const error = new SytuiAppError({
        code: "SYTUI_APP_FAILURE",
        message: diagnostic,
        remedy: "retry with a safe configuration",
        cause: diagnostic,
      });

      expect(error.message).toBe("<redacted>");
      expect(error.cause).toBe("<redacted>");
      expect(formatSytuiError(error)).not.toContain(diagnostic);
      expect(JSON.stringify(error)).not.toContain(diagnostic);
    }
  });

  it("redacts temporary AWS and Azure connection credentials in every public field", () => {
    const diagnostics = [
      "request failed: AWS_ACCESS_KEY_ID=ASIAIOSFODNN7EXAMPLE",
      "request failed: AWS_SESSION_TOKEN=temporary-session-token",
      "storage failed: DefaultEndpointsProtocol=https;AccountName=demo;AccountKey=QWxhZGRpbjpPcGVuU2VzYW1lLXNlY3JldA==;EndpointSuffix=core.windows.net",
      "storage failed: AZURE_STORAGE_CONNECTION_STRING=DefaultEndpointsProtocol=https;AccountName=demo;AccountKey=azure-account-secret;EndpointSuffix=core.windows.net",
      "storage failed: SharedAccessSignature=sv=2024-01-01&ss=b&srt=s&sig=azure-signature",
      "storage failed: AZURE_STORAGE_SAS_TOKEN=azure-sas-secret",
    ] as const;

    for (const diagnostic of diagnostics) {
      const error = new SytuiAppError({
        code: "SYTUI_APP_FAILURE",
        message: diagnostic,
        remedy: diagnostic,
        cause: diagnostic,
      });

      expect(error.message).toBe("<redacted>");
      expect(error.remedy).toBe("<redacted>");
      expect(error.cause).toBe("<redacted>");
      expect(formatSytuiError(error)).not.toContain(diagnostic);
      expect(error.toJSON()).not.toMatchObject({
        message: diagnostic,
        remedy: diagnostic,
        cause: diagnostic,
      });
      expect(JSON.stringify(error)).not.toContain(diagnostic);
    }
  });

  it("redacts credential provenance without relying on a snake-case label", () => {
    const diagnostics = [
      "temporary AWS session id: ASIAIOSFODNN7EXAMPLE",
      "storage AccountKey: azure-account-secret",
      "request authToken=private-auth-token",
      "request JWT eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signature",
    ] as const;

    for (const diagnostic of diagnostics) {
      const error = new SytuiAppError({
        code: "SYTUI_APP_FAILURE",
        message: diagnostic,
        remedy: diagnostic,
        cause: diagnostic,
      });

      expect(error.message).toBe("<redacted>");
      expect(error.remedy).toBe("<redacted>");
      expect(error.cause).toBe("<redacted>");
      expect(JSON.stringify(error)).not.toContain(diagnostic);
    }
  });

  it("does not redact ordinary words that merely mention credential terms", () => {
    const diagnostics = [
      "the api_key field is optional",
      "secret access token metadata is displayed",
      "preapi_key=value is not a credential identifier",
    ] as const;

    for (const diagnostic of diagnostics) {
      const error = new SytuiAppError("SYTUI_APP_FAILURE", diagnostic);

      expect(error.message).toBe(diagnostic);
      expect(error.cause).toBeUndefined();
    }
  });

  it("removes control bytes and terminal hyperlinks before exposing diagnostics", () => {
    const error = new SytuiAppError(
      "SYTUI_APP_FAILURE",
      "render failed\u0000\u001b]8;;https://private.example/secret\u0007next\u009b31m",
    );

    expect(error.message).toBe("render failed�next�31m");
    expect(error.message).not.toContain("\u0000");
    expect(error.message).not.toContain("\u001b");
    expect(error.message).not.toContain("private.example");
    expect(formatSytuiError(error)).not.toContain("private.example");
  });

  it("removes bidirectional control characters before exposing diagnostics", () => {
    const error = new SytuiAppError(
      "SYTUI_APP_FAILURE",
      "left\u202Eright\u2066isolated\u2069\u200F",
    );

    expect(error.message).toBe("left�right�isolated��");
    expect(error.message).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u);
  });

  it("redacts normalized and bidi-obscured credential labels", () => {
    const diagnostics = [
      "ｐａｓｓｗｏｒｄ＝hunter2",
      "pa\u202Essword=hunter2",
      "token\u2066=sk-live-private",
      "credential private_\u202Ekey",
    ] as const;

    for (const diagnostic of diagnostics) {
      const error = new SytuiAppError("SYTUI_APP_FAILURE", diagnostic);
      expect(error.message).toBe("<redacted>");
      expect(error.remedy).toBe("review the application error and try again");
      expect(JSON.stringify(error)).not.toContain("hunter2");
      expect(JSON.stringify(error)).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u);
    }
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
      "SYTUI_UNKNOWN_ERROR: unexpected application failure — review the application error and try again",
    );
    expect(formatSytuiError({ reason: "not an error" })).toBe(
      "SYTUI_UNKNOWN_ERROR: unexpected application failure — review the application error and try again",
    );
  });

  it("does not format an untrusted serialized error as an owned error", () => {
    const serialized: SytuiError = {
      code: "SYTUI_APP_FAILURE",
      message: "caller-controlled message",
      remedy: "caller-controlled remedy",
      redacted: true,
    };

    expect(isSytuiError(serialized)).toBe(true);
    expect(formatSytuiError(serialized)).toBe(
      "SYTUI_UNKNOWN_ERROR: unexpected application failure — review the application error and try again",
    );
  });

  it("rejects inherited markers and credential-shaped public codes", () => {
    const inherited: Record<string, unknown> = {};
    Object.setPrototypeOf(inherited, {
      code: "SYTUI_APP_FAILURE",
      message: "safe message",
      remedy: "retry",
      redacted: true,
    });
    expect(isSytuiError(inherited)).toBe(false);

    const secretCode = "sk-live-forged-secret";
    const forged = {
      code: secretCode,
      message: "safe message",
      remedy: "retry",
      redacted: true as const,
    };
    expect(isSytuiError(forged)).toBe(false);

    const error = new SytuiAppError({ ...forged });
    expect(error.code).toBe("SYTUI_APP_FAILURE");
    expect(JSON.stringify(error)).not.toContain(secretCode);
    expect(formatSytuiError(error)).not.toContain(secretCode);
  });

  it("adapts unknown failures without retaining the source error", () => {
    const source = new Error("source failed\u001b[31m");
    const adapted = adaptPublicFailure(source);

    expect(adapted).toBeInstanceOf(SytuiAppError);
    expect(adapted).not.toBe(source);
    const publicError = requireSytuiError(adapted);
    expect(publicError.code).toBe("SYTUI_APP_FAILURE");
    expect(publicError.message).toBe("unexpected application failure");
    expect(publicError.cause).toBeUndefined();
    expect(publicError.redacted).toBe(true);
  });

  it("does not trust a partial serialized error marker", () => {
    const forged = Object.freeze({ redacted: true, code: "SYTUI_APP_FAILURE" });
    const adapted = adaptPublicFailure(forged);

    expect(adapted).toBeInstanceOf(SytuiAppError);
    expect(adapted).not.toBe(forged);
    const publicError = requireSytuiError(adapted);
    expect(publicError.code).toBe("SYTUI_APP_FAILURE");
    expect(publicError.message).toBe("unexpected application failure");
    expect(publicError.redacted).toBe(true);
  });

  it("fails closed for forged redacted objects containing credentials", () => {
    const secret = "Authorization: Bearer forged-secret";
    const forged = Object.freeze({
      redacted: true,
      code: "SYTUI_APP_FAILURE",
      message: secret,
      remedy: "retry",
      cause: secret,
    });

    expect(isSytuiError(forged)).toBe(false);
    const adapted = adaptPublicFailure(forged);
    expect(adapted).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
      redacted: true,
    });
    expect(JSON.stringify(adapted)).not.toContain(secret);
  });

  it("redacts aggregate members and bounds their public shape", () => {
    const source = new Error("private\u001b[31m details");
    const forged = { redacted: true, code: "SYTUI_APP_FAILURE" };
    const adapted = adaptPublicFailure(
      new AggregateError([source, forged], "private aggregate details\u001b[31m"),
    );

    const aggregate = requireAggregateError(adapted);
    expect(aggregate.message).toBe("SyTUI operation failed");
    expect(aggregate.errors).toHaveLength(2);
    expect(aggregate.errors).not.toContain(source);
    expect(aggregate.errors.every((cause) => isSytuiError(cause))).toBe(true);
    const first = requireSytuiError(aggregate.errors[0]);
    expect(first.message).toBe("unexpected application failure");
    expect(first.message).not.toContain("\u001b");
  });

  it("does not trust structural TerminalAppError lookalikes", () => {
    const forged = Object.assign(new Error("private host failure"), {
      name: "TerminalAppError",
      code: "SYTUI_APP_RENDER_FAILURE",
      expected: "password=private-secret",
      received: "Authorization: Bearer private-secret",
      remedy: "token=private-secret",
    });

    const adapted = adaptPublicFailure(forged);
    const publicError = requireSytuiError(adapted);
    expect(publicError).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
      remedy: "review the application error and try again",
      redacted: true,
    });
    expect(publicError.cause).toBeUndefined();
    expect(JSON.stringify(publicError)).not.toContain("private-secret");
  });

  it("does not trust objects that only inherit the terminal error prototype", () => {
    const forged: Record<string, unknown> = {};
    Object.setPrototypeOf(forged, TerminalAppError.prototype);
    forged.name = "TerminalAppError";
    forged.code = "SYTUI_APP_RENDER_FAILURE";
    forged.expected = "a valid rendered frame";
    forged.received = "terminal app render failed";
    forged.remedy = "retry";

    const adapted = adaptPublicFailure(forged);
    expect(requireSytuiError(adapted)).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
      redacted: true,
    });
  });

  it("projects trusted terminal failures from a closed safe summary", () => {
    const source = new TerminalAppError(
      "SYTUI_APP_RENDER_FAILURE",
      "password=private-secret",
      "Authorization: Bearer private-secret",
      "token=private-secret",
    );

    const adapted = adaptPublicFailure(source);
    const publicError = requireSytuiError(adapted);
    expect(publicError).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      message: "terminal app render failed",
      remedy: "repair the terminal app boundary and run it again",
      redacted: true,
    });
    expect(publicError.cause).toBe(
      "expected a valid rendered frame; received terminal app render failed",
    );
    expect(JSON.stringify(publicError)).not.toContain("private-secret");
  });

  it("fails closed when a serialized error exposes throwing getters", () => {
    const hostile = {};
    Object.defineProperties(hostile, {
      redacted: {
        get: () => {
          throw new Error("private marker");
        },
      },
      code: { get: () => "SYTUI_APP_FAILURE" },
      message: { get: () => "private message" },
      remedy: { get: () => "retry" },
    });

    expect(isSytuiError(hostile)).toBe(false);
    expect(formatSytuiError(hostile)).toBe(
      "SYTUI_UNKNOWN_ERROR: unexpected application failure — review the application error and try again",
    );
    const adapted = adaptPublicFailure(hostile);
    expect(adapted).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
      redacted: true,
    });
  });

  it("fails closed when error constructor options expose throwing getters", () => {
    const hostileOptions = {
      get code(): string {
        throw new Error("private code");
      },
      get message(): string {
        return "password=hunter2";
      },
      get remedy(): string {
        return "retry";
      },
    };

    const error = new SytuiAppError(hostileOptions);

    expect(error).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
      remedy: "review the application error and try again",
      redacted: true,
    });
  });

  it("canonicalizes public errors instead of returning caller-owned instances", () => {
    const source = new SytuiAppError({
      code: "SYTUI_APP_FAILURE",
      message: "safe message",
      remedy: "retry",
      cause: "safe cause",
    });

    const adapted = adaptPublicFailure(source);
    expect(adapted).toBeInstanceOf(SytuiAppError);
    expect(adapted).not.toBe(source);
    expect(adapted).toEqual(source);
  });

  it("bounds aggregate member access without invoking array materialization", () => {
    const members = Array.from<unknown>({ length: 10_000 });
    let reads = 0;
    Object.defineProperty(members, "0", {
      configurable: true,
      get: () => {
        reads += 1;
        return new Error("private member");
      },
    });
    const source = new AggregateError([], "private details");
    Object.defineProperty(source, "errors", { configurable: true, get: () => members });
    const adapted = adaptPublicFailure(source);
    const aggregate = requireAggregateError(adapted);

    expect(aggregate.errors).toHaveLength(17);
    expect(reads).toBe(1);
    expect(aggregate.errors.at(-1)).toMatchObject({
      message: "additional aggregate failures omitted: 9984",
    });
  });
});
