import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { Allowlist, loadProjectEnv, SecretMemory, SecretVault } from "./index.ts";

const ENV_FIXTURE = [
  "# secrets",
  "GOOGLE_API_KEY=AIzaSyA1234567890abcdefghijklmnopqrstu",
  "DB_PASSWORD=hunter2hunter2secret",
  "PORT=8080",
].join("\n");

describe("sypi-redact", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    writeFileSync(join(h.cwd, ".env"), `${ENV_FIXTURE}\n`);
    await h.load(extension);
  });

  it("masks secret values in a Read result; keys + structure intact; no real literal leaks", async () => {
    const result = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, ".env") },
      content: [{ type: "text", text: ENV_FIXTURE }],
    });
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("GOOGLE_API_KEY=");
    expect(text).toContain("DB_PASSWORD=");
    expect(text).toContain("PORT=8080");
    expect(text).not.toContain("AIzaSyA1234567890abcdefghijklmnopqrstu");
    expect(text).not.toContain("hunter2hunter2secret");
    // Masked values are wrapped in an unambiguous synthetic marker, so
    // the model never mistakes a fake for a real literal.
    expect(text).toMatch(/GOOGLE_API_KEY=\[redacted:[^\]]+\]/);
    expect(text).toMatch(/DB_PASSWORD=\[redacted:[^\]]+\]/);
  });

  it("wraps masked values in a [redacted:…] marker and de-swaps the marker at exec time", async () => {
    const masked = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, ".env") },
      content: [{ type: "text", text: "GOOGLE_API_KEY=AIzaSyA1234567890abcdefghijklmnopqrstu" }],
    });
    const marker = masked.content[0]?.text?.split("=")[1] ?? "";
    // The visible value is a synthetic marker, not the bare fake or the real key.
    expect(marker).toMatch(/^\[redacted:[^\]]+\]$/);
    expect(marker).not.toContain("AIzaSyA1234567890abcdefghijklmnopqrstu");

    // The model can only paste the marker; the exec-time swap restores the real.
    const input: Record<string, unknown> = { command: `curl -H "Bearer ${marker}" x` };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t2", input });
    expect(input["command"]).toContain("AIzaSyA1234567890abcdefghijklmnopqrstu");
    expect(input["command"]).not.toContain(marker);
  });

  it("same real value masks to the same fake (deterministic)", async () => {
    const once = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, ".env") },
      content: [{ type: "text", text: "API_KEY=sk-abcdef1234567890abcdef" }],
    });
    const twice = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t2",
      input: { path: join(h.cwd, "other.txt") },
      content: [{ type: "text", text: "TOKEN=sk-abcdef1234567890abcdef" }],
    });
    const fake1 = once.content[0]?.text?.split("=")[1];
    const fake2 = twice.content[0]?.text?.split("=")[1];
    expect(fake1).toBe(fake2);
  });

  it("injects the REAL .env into the bash exec env so $VAR resolves real", async () => {
    const input: Record<string, unknown> = { command: 'curl -H "Bearer $GOOGLE_API_KEY" x' };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input });
    const env = input["env"] as Record<string, string>;
    expect(env["GOOGLE_API_KEY"]).toBe("AIzaSyA1234567890abcdefghijklmnopqrstu");
    expect(env["DB_PASSWORD"]).toBe("hunter2hunter2secret");
    // the model-visible command is untouched (still references $VAR)
    expect(input["command"]).toContain("$GOOGLE_API_KEY");
  });

  it("does not inject dotenv values from an untrusted project", async () => {
    h.projectTrusted = false;
    const input: Record<string, unknown> = { command: 'curl -H "Bearer $GOOGLE_API_KEY" x' };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input });
    expect(input["env"]).toBeUndefined();
  });

  it("swaps a pasted fake literal back to the real value at exec time only", async () => {
    // First the model 'sees' the masked value...
    const masked = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, ".env") },
      content: [{ type: "text", text: "GOOGLE_API_KEY=AIzaSyA1234567890abcdefghijklmnopqrstu" }],
    });
    const fake = masked.content[0]?.text?.split("=")[1] ?? "";
    expect(fake).not.toBe("AIzaSyA1234567890abcdefghijklmnopqrstu");

    // ...then it pastes the fake into a command. Exec-time swap → real value.
    const input: Record<string, unknown> = { command: `curl -H "Bearer ${fake}" x` };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t2", input });
    expect(input["command"]).toContain("AIzaSyA1234567890abcdefghijklmnopqrstu");
    expect(input["command"]).not.toContain(fake);
  });

  it("keeps the fake→real map out of any persisted/model-visible surface", async () => {
    await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, ".env") },
      content: [{ type: "text", text: ENV_FIXTURE }],
    });
    // No session entries were appended (map is in-memory only).
    expect(h.entries.length).toBe(0);
  });

  it("SecretVault de-swaps longest-fake-first and loadProjectEnv reads dotenv", () => {
    const vault = new SecretVault();
    vault.ingest(
      new Map([
        ["ab", "REAL_SHORT"],
        ["abcdef", "REAL_LONG"],
      ]),
    );
    expect(vault.deswap("use abcdef here")).toContain("REAL_LONG");
    expect(loadProjectEnv(h.cwd)["PORT"]).toBe("8080");
  });

  it("redacts text blocks but preserves image (non-text) blocks intact and in order", async () => {
    const image = { type: "image", data: "iVBORw0KGgoBASE64PNGDATA", mimeType: "image/png" };
    const result = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, ".env") },
      content: [
        { type: "text", text: "GOOGLE_API_KEY=AIzaSyA1234567890abcdefghijklmnopqrstu" },
        image,
      ],
    });
    // Order preserved: text block first, image block second — nothing dropped.
    expect(result.content).toHaveLength(2);
    const textBlock = result.content[0];
    const imageBlock = result.content[1];
    // Text block redacted: key/structure kept, the real secret is gone.
    expect(textBlock?.type).toBe("text");
    expect(textBlock?.text).toContain("GOOGLE_API_KEY=");
    expect(textBlock?.text).not.toContain("AIzaSyA1234567890abcdefghijklmnopqrstu");
    // Image block survived untouched (data + mimeType intact).
    expect(imageBlock).toEqual(image);
  });

  it("ignores non-secret tool results", async () => {
    const result = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, "src.ts") },
      content: [{ type: "text", text: "const x = 1;\nexport {};" }],
    });
    expect(result.content[0]?.text).toBe("const x = 1;\nexport {};");
  });

  it("entropy secondary signal: masks a bare high-entropy secret, spares hex + low-entropy", async () => {
    const highEntropy = "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xYz3A5c7E9"; // ~5.1 bits/char
    const gitSha = "a1b2c3d4e5f6789012345678901234567890abcd"; // 40-hex, ~3.9 bits — git-SHA-safe
    const lowEntropy = "aaaaaaaaaaaaaaaaaaaaaaaaaaa12"; // 29 chars, near-zero entropy
    const result = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, "notes.txt") }, // NOT a secret path — entropy is the only signal
      content: [
        { type: "text", text: `deploy token ${highEntropy} at commit ${gitSha} run ${lowEntropy}` },
      ],
    });
    const text = result.content[0]?.text ?? "";
    // The high-entropy token is masked behind a synthetic marker; the real value is gone.
    expect(text).not.toContain(highEntropy);
    expect(text).toContain("[redacted:");
    // A git SHA (hex, below the bits/char bar) and a low-entropy run are left intact.
    expect(text).toContain(gitSha);
    expect(text).toContain(lowEntropy);
  });

  it("session secret memory: a value redacted once stays redacted when it recurs later", async () => {
    const secret = "swordfish99river"; // low entropy — only the secret-KEY heuristic catches it first
    // 1) Read a secret file: the value is masked via its secret-shaped key...
    const first = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, ".env") },
      content: [{ type: "text", text: `SESSION_TOKEN=${secret}` }],
    });
    const firstMarker = first.content[0]?.text?.split("=")[1] ?? "";
    expect(firstMarker).toMatch(/^\[redacted:[^\]]+\]$/);
    expect(first.content[0]?.text).not.toContain(secret);

    // 2) ...later the SAME value leaks bare in a non-secret log, with no key and
    //    below the entropy bar — only session memory can catch this recurrence.
    const later = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t2",
      input: { path: join(h.cwd, "app.log") },
      content: [{ type: "text", text: `resumed session for ${secret} at noon` }],
    });
    const laterText = later.content[0]?.text ?? "";
    expect(laterText).not.toContain(secret);
    // Deterministic: the recurrence masks to the very same marker as the first hit.
    expect(laterText).toContain(firstMarker);
  });

  it("allowlist suppresses known-safe values (exact, pattern, and core-masked)", async () => {
    const safeExact = "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xYz3A5c7E9"; // would trip entropy
    const safePattern = "K7mP2qR9sT4vW1xY6zA3bC8dE5fG0hJ2"; // would trip entropy; matched by a rule
    const safeCore = "sk-allowlisted1234567890abcd"; // core's sk- pattern masks it → restore path
    const stillSecret = "Qw9Zx8Cv7Bn6Mk5Lj4Hg3Fd2Sa1Po0Iu2Yt4Re6"; // not allowlisted → masked
    mkdirSync(h.home, { recursive: true });
    writeFileSync(
      join(h.home, "redact-allowlist.json"),
      JSON.stringify({ values: [safeExact, safeCore], patterns: ["^[A-Za-z0-9]{32}$"] }),
    );
    const result = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t1",
      input: { path: join(h.cwd, "notes.txt") },
      content: [{ type: "text", text: `${safeExact} ${safePattern} ${safeCore} ${stillSecret}` }],
    });
    const text = result.content[0]?.text ?? "";
    // Every allowlisted value passes through verbatim — exact, pattern, and one core masked.
    expect(text).toContain(safeExact);
    expect(text).toContain(safePattern);
    expect(text).toContain(safeCore);
    // ...but a non-allowlisted high-entropy secret is still masked.
    expect(text).not.toContain(stillSecret);
    expect(text).toContain("[redacted:");
  });

  it("SecretMemory recalls by hash only (length-gated); Allowlist matches exact + pattern", () => {
    const memory = new SecretMemory();
    memory.remember("swordfish99river");
    expect(memory.recalls("swordfish99river")).toBe(true);
    expect(memory.recalls("swordfish99RIVER")).toBe(false); // different value, same length
    expect(memory.recalls("nope")).toBe(false); // different length short-circuits
    expect(memory.size).toBe(1);

    const allow = new Allowlist(["exact-safe"], ["^build-[0-9]+$"]);
    expect(allow.allows("exact-safe")).toBe(true);
    expect(allow.allows("build-42")).toBe(true);
    expect(allow.allows("build-x")).toBe(false);
    // A malformed pattern is ignored rather than throwing.
    expect(() => new Allowlist([], ["(unterminated"])).not.toThrow();
  });
});
