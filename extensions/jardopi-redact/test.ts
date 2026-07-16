import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { loadProjectEnv, SecretVault } from "./index.ts";

const ENV_FIXTURE = [
  "# secrets",
  "GOOGLE_API_KEY=AIzaSyA1234567890abcdefghijklmnopqrstu",
  "DB_PASSWORD=hunter2hunter2secret",
  "PORT=8080",
].join("\n");

describe("jardopi-redact", () => {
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
    // Masked values are wrapped in an unambiguous synthetic marker (T-177), so
    // the model never mistakes a fake for a real literal.
    expect(text).toMatch(/GOOGLE_API_KEY=\[redacted:[^\]]+\]/);
    expect(text).toMatch(/DB_PASSWORD=\[redacted:[^\]]+\]/);
  });

  it("wraps masked values in a [redacted:…] marker and de-swaps the marker at exec time (T-177)", async () => {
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
});
