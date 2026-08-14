import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import {
  createReplayFixture,
  redactReplayFixture,
  writeReplayFixture,
} from "./utils/replay-fixture.ts";

const interactionSchema = Type.Object(
  {
    request: Type.Object({ url: Type.String(), authorization: Type.String() }),
    response: Type.Object({ status: Type.Integer() }),
  },
  { additionalProperties: false },
);

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function createTemporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-replay-fixture-"));
  temporaryRoots.push(root);
  return root;
}

describe("replay fixtures", () => {
  it("validates interactions and detects unused entries", () => {
    const fixture = createReplayFixture(interactionSchema, [
      {
        request: { url: "https://example.test/one", authorization: "Bearer first" },
        response: { status: 200 },
      },
      {
        request: { url: "https://example.test/two", authorization: "Bearer second" },
        response: { status: 201 },
      },
    ]);

    expect(fixture.take().response.status).toBe(200);
    expect(fixture.remaining).toBe(1);
    expect(() => fixture.assertExhausted()).toThrow("1 unused interaction");
    fixture.take();
    expect(() => fixture.assertExhausted()).not.toThrow();
    expect(() => fixture.take()).toThrow("no remaining interactions");
  });

  it("rejects interactions that do not match the supplied schema", () => {
    expect(() =>
      createReplayFixture(interactionSchema, [
        { request: { url: "https://example.test", authorization: "Bearer test" }, response: {} },
      ]),
    ).toThrow("Invalid replay fixture interaction 0");
  });

  it("redacts credentials without mutating the captured interaction", () => {
    const interaction = {
      request: {
        authorization: "Bearer sk-secret-token",
        url: "https://example.test/v1?api_key=AIzaSecretKey",
      },
      response: { status: 200 },
    };

    expect(redactReplayFixture(interaction)).toEqual({
      request: {
        authorization: "[REDACTED]",
        url: "https://example.test/v1?api_key=[REDACTED]",
      },
      response: { status: 200 },
    });
    expect(interaction.request.authorization).toBe("Bearer sk-secret-token");
  });

  it("writes redacted fixtures atomically", () => {
    const root = createTemporaryRoot();
    const targetPath = join(root, "fixtures", "replay.json");
    mkdirSync(join(root, "fixtures"));
    writeFileSync(targetPath, "stale", { encoding: "utf8", flag: "w" });

    writeReplayFixture(targetPath, interactionSchema, [
      {
        request: {
          authorization: "Bearer sk-secret-token",
          url: "https://example.test/v1?access_token=secret-value",
        },
        response: { status: 200 },
      },
    ]);

    expect(JSON.parse(readFileSync(targetPath, "utf8"))).toEqual([
      {
        request: {
          authorization: "[REDACTED]",
          url: "https://example.test/v1?access_token=[REDACTED]",
        },
        response: { status: 200 },
      },
    ]);
    expect(existsSync(targetPath)).toBe(true);
    expect(readdirSync(join(root, "fixtures")).some((name) => name.includes(".tmp-"))).toBe(false);
  });
});
