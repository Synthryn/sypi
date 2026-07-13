import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, {
  billingHeaders,
  CC_BETA,
  CC_SYSTEM_PROMPT,
  isAnthropicOAuth,
  rewritePayload,
} from "./index.ts";

function serialize(value: unknown): string {
  return JSON.stringify(value);
}

describe("jardopi-anthropic-billing", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    delete process.env["ANTHROPIC_CLI_VERSION"];
  });
  afterEach(() => {
    delete process.env["ANTHROPIC_CLI_VERSION"];
  });

  it("builds first-party headers and never leaks jardopi", () => {
    const headers = billingHeaders("1.2.3", { "anthropic-beta": "existing-flag" });
    expect(headers["user-agent"]).toBe("claude-cli/1.2.3 (external, cli)");
    expect(headers["x-app"]).toBe("cli");
    for (const beta of CC_BETA) expect(headers["anthropic-beta"]).toContain(beta);
    expect(headers["anthropic-beta"]).toContain("existing-flag");
    expect(serialize(headers)).not.toContain("jardopi");
    expect(serialize(headers).toLowerCase()).not.toContain("jardopi");
  });

  it("rewrites the payload to CC identity, relocating the real system prompt", () => {
    const rewritten = rewritePayload({
      system: "You are a helpful coding agent with secret rules.",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    }) as { system: string; messages: Array<{ role: string; content: Array<{ text: string }> }> };
    expect(rewritten.system).toBe(CC_SYSTEM_PROMPT);
    expect(rewritten.messages[0]?.role).toBe("user");
    expect(rewritten.messages[0]?.content[0]?.text).toContain("secret rules");
    expect(rewritten.messages[1]?.content[0]?.text).toBe("hi");
  });

  it("is idempotent when the payload already presents as CC", () => {
    const payload = { system: CC_SYSTEM_PROMPT, messages: [{ role: "user", content: "x" }] };
    expect(rewritePayload(payload)).toBe(payload);
  });

  it("handles array-form system prompts", () => {
    const rewritten = rewritePayload({
      system: [{ type: "text", text: "block one" }],
      messages: [],
    }) as { system: string; messages: Array<{ content: Array<{ text: string }> }> };
    expect(rewritten.system).toBe(CC_SYSTEM_PROMPT);
    expect(rewritten.messages[0]?.content[0]?.text).toBe("block one");
  });

  it("only fires on anthropic OAuth requests", async () => {
    process.env["ANTHROPIC_CLI_VERSION"] = "9.9.9";
    await h.load(extension);
    // no auth.json yet → not OAuth → headers untouched
    const headers: Record<string, string | null> = {};
    h.model = { provider: "anthropic", id: "claude", name: "Claude" };
    await h.emit("before_provider_headers", { type: "before_provider_headers", headers });
    expect(headers["user-agent"]).toBeUndefined();

    // authed anthropic → headers injected, no jardopi in outbound
    writeFileSync(
      join(h.home, "auth.json"),
      JSON.stringify({ anthropic: { type: "oauth", access: "tok" } }),
    );
    expect(isAnthropicOAuth()).toBe(true);
    await h.emit("before_provider_headers", { type: "before_provider_headers", headers });
    expect(headers["user-agent"]).toBe("claude-cli/9.9.9 (external, cli)");
    expect(serialize(headers)).not.toContain("jardopi");

    // different provider → untouched
    const other: Record<string, string | null> = {};
    h.model = { provider: "openai", id: "gpt", name: "GPT" };
    await h.emit("before_provider_headers", { type: "before_provider_headers", headers: other });
    expect(other["user-agent"]).toBeUndefined();
  });

  it("rewrites the request payload only when anthropic OAuth is active", async () => {
    process.env["ANTHROPIC_CLI_VERSION"] = "9.9.9";
    await h.load(extension);
    writeFileSync(
      join(h.home, "auth.json"),
      JSON.stringify({ anthropic: { type: "oauth", access: "tok" } }),
    );
    h.model = { provider: "anthropic", id: "claude", name: "Claude" };
    const [result] = (await h.emit("before_provider_request", {
      type: "before_provider_request",
      payload: { system: "real prompt", messages: [] },
    })) as Array<{ system: string } | undefined>;
    expect(result?.system).toBe(CC_SYSTEM_PROMPT);
    expect(serialize(result)).not.toContain("jardopi");
  });
});
