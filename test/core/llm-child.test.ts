import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { authPath } from "../../core/paths.ts";
import {
  type AuthMap,
  cheapQuery,
  type CheapQueryOptions,
  credentialValid,
  extractAssistantText,
  parseFinalText,
  resolveCheapProvider,
  type SpawnChild,
} from "../../core/llm-child.ts";
import { createHarness } from "../harness.ts";

const NOW = 1_000_000;
const oauth = (): unknown => ({ type: "oauth", access: "tok", expires: NOW + 100_000 });
const apiKey = (): unknown => ({ type: "api_key", key: "sk-test-key" });

interface ArgSink {
  model?: string | undefined;
  prompt?: string | undefined;
  system?: string | undefined;
}

/** A one-shot fake spawn resolving fixed stdout, recording the args it got. */
function fakeSpawn(stdout: string, sink?: ArgSink): SpawnChild {
  return (model, prompt, system) => {
    if (sink !== undefined) {
      sink.model = model;
      sink.prompt = prompt;
      sink.system = system;
    }
    return { wait: Promise.resolve(stdout), kill: () => {} };
  };
}

/** A spawn seam that throws synchronously (fail-closed check). */
const boomSpawn: SpawnChild = () => {
  throw new Error("spawn blew up");
};

/** A JSON-mode assistant `message_end` line carrying `text`. */
function assistantLine(text: string): string {
  return JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text }] },
  });
}

describe("core/llm-child credentialValid", () => {
  it("accepts a non-empty api key and a live/refreshable oauth token", () => {
    expect(credentialValid(apiKey(), NOW)).toBe(true);
    expect(credentialValid(oauth(), NOW)).toBe(true);
    expect(
      credentialValid({ type: "oauth", access: "tok", expires: NOW - 1, refresh: "r" }, NOW),
    ).toBe(true);
  });

  it("rejects junk, empty keys, and expired oauth with no refresh", () => {
    expect(credentialValid(undefined, NOW)).toBe(false);
    expect(credentialValid({ type: "api_key", key: "" }, NOW)).toBe(false);
    expect(credentialValid({ type: "oauth", access: "tok", expires: NOW - 1 }, NOW)).toBe(false);
  });
});

describe("core/llm-child resolveCheapProvider precedence", () => {
  it("prefers subscription OAuth over the metered floor", () => {
    const auth: AuthMap = { minimax: oauth(), openrouter: apiKey() };
    expect(resolveCheapProvider(auth, NOW)?.authKey).toBe("minimax");
  });

  it("prefers the first authed subscription plan in catalog order", () => {
    const auth: AuthMap = { "kimi-coding": oauth(), xai: oauth() };
    expect(resolveCheapProvider(auth, NOW)?.model).toBe("kimi-coding/kimi-for-coding-highspeed");
  });

  it("falls back to the metered floor (deepseek via openrouter) when only it is authed", () => {
    const provider = resolveCheapProvider({ openrouter: apiKey() }, NOW);
    expect(provider?.authKey).toBe("openrouter");
    expect(provider?.model).toContain("deepseek");
  });

  it("returns undefined when nothing is authed", () => {
    expect(resolveCheapProvider({}, NOW)).toBeUndefined();
  });
});

describe("core/llm-child extractAssistantText / parseFinalText", () => {
  it("extracts assistant text and skips non-assistant / malformed lines", () => {
    expect(extractAssistantText(assistantLine("hi"))).toBe("hi");
    expect(extractAssistantText('{"type":"message_start"}')).toBeUndefined();
    expect(extractAssistantText("not json")).toBeUndefined();
    expect(extractAssistantText("")).toBeUndefined();
  });

  it("keeps the LAST assistant message with text", () => {
    const stdout = [
      '{"type":"message_start"}',
      assistantLine("intermediate"),
      JSON.stringify({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] },
      }),
      assistantLine("final answer"),
    ].join("\n");
    expect(parseFinalText(stdout)).toBe("final answer");
  });
});

describe("core/llm-child cheapQuery", () => {
  const base = (auth: AuthMap, over: Partial<CheapQueryOptions>): CheapQueryOptions => {
    createHarness();
    writeFileSync(authPath(), JSON.stringify(auth));
    return { now: () => NOW, ...over };
  };

  it("returns undefined with no auth (fail-closed) and never spawns", async () => {
    let spawned = false;
    const spy: SpawnChild = (m, p) => {
      spawned = true;
      return fakeSpawn("")(m, p, undefined);
    };
    const opts = base({}, { spawn: spy });
    expect(await cheapQuery("hello", opts)).toBeUndefined();
    expect(spawned).toBe(false);
  });

  it("resolves the child's final answer on the cheapest authed provider", async () => {
    const sink: ArgSink = {};
    const opts = base(
      { minimax: oauth(), openrouter: apiKey() },
      { spawn: fakeSpawn([assistantLine("intermediate"), assistantLine("done")].join("\n"), sink) },
    );
    expect(await cheapQuery("summarize", opts)).toBe("done");
    expect(sink.model).toBe("minimax/MiniMax-M2.7-highspeed");
  });

  it("times out and kills a hung child, returning undefined", async () => {
    let killed = false;
    const hung: SpawnChild = () => ({
      wait: new Promise<string | undefined>(() => {}),
      kill: () => {
        killed = true;
      },
    });
    const opts = base({ openrouter: apiKey() }, { spawn: hung, timeoutMs: 5 });
    expect(await cheapQuery("hello", opts)).toBeUndefined();
    expect(killed).toBe(true);
  });

  it("returns undefined when the child exits with no parsable answer", async () => {
    const opts = base({ openrouter: apiKey() }, { spawn: fakeSpawn('{"type":"message_start"}') });
    expect(await cheapQuery("hello", opts)).toBeUndefined();
  });

  it("caps the answer to maxChars", async () => {
    const opts = base(
      { openrouter: apiKey() },
      { spawn: fakeSpawn(assistantLine("x".repeat(100))), maxChars: 10 },
    );
    expect(await cheapQuery("hello", opts)).toBe("x".repeat(10));
  });

  it("passes the prompt and system block through to the spawn seam", async () => {
    const sink: ArgSink = {};
    const opts = base(
      { openrouter: apiKey() },
      { spawn: fakeSpawn(assistantLine("ok"), sink), system: "SYS" },
    );
    await cheapQuery("QUESTION", opts);
    expect(sink.prompt).toBe("QUESTION");
    expect(sink.system).toBe("SYS");
  });

  it("never throws — a spawn that throws resolves undefined", async () => {
    const opts = base({ openrouter: apiKey() }, { spawn: boomSpawn });
    await expect(cheapQuery("hello", opts)).resolves.toBeUndefined();
  });
});
