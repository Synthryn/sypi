import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { authPath } from "../../../core/paths.ts";
import {
  type AuthMap,
  cheapQuery,
  type CheapQueryOptions,
  credentialValid,
  extractAssistantText,
  parseFinalText,
  recentCheapQueryFailures,
  resolveCheapProvider,
  type SpawnChild,
} from "../../../core/llm-child.ts";
import { createHarness } from "../../../test/harness.ts";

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

/** A spawn seam whose child never settles (drives the timeout path). */
const hangingSpawn: SpawnChild = () => ({
  wait: new Promise<string | undefined>(() => {}),
  kill: () => {},
});

/** Records every spawn call: how many, and the schema arg each was handed. */
interface SpawnLog {
  calls: number;
  schemas: unknown[];
}

/** A fake spawn that returns `responses[i]` on the i-th call (last repeats),
 *  logging the call count and the schema arg — for the constrained/retry paths. */
function scriptedSpawn(responses: readonly string[], log?: SpawnLog): SpawnChild {
  let i = 0;
  return (_model, _prompt, _system, schema) => {
    if (log !== undefined) {
      log.calls += 1;
      log.schemas.push(schema);
    }
    const out = responses[Math.min(i, responses.length - 1)] ?? "";
    i += 1;
    return { wait: Promise.resolve(out), kill: () => {} };
  };
}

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

  it("fails closed without executing a pi-only PATH fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-llm-pi-only-"));
    const marker = join(dir, "pi-executed");
    const pi = join(dir, "pi");
    writeFileSync(
      pi,
      `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(marker)}, "1");\n`,
    );
    chmodSync(pi, 0o755);
    const previousPath = process.env["PATH"];
    const previousCommand = process.env["SYPI_LLM_CMD"];
    process.env["PATH"] = dir;
    delete process.env["SYPI_LLM_CMD"];
    try {
      const opts = base({ openrouter: apiKey() }, { timeoutMs: 1_000 });
      await expect(cheapQuery("hello", opts)).resolves.toBeUndefined();
      expect(existsSync(marker)).toBe(false);
    } finally {
      if (previousPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = previousPath;
      if (previousCommand === undefined) delete process.env["SYPI_LLM_CMD"];
      else process.env["SYPI_LLM_CMD"] = previousCommand;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("core/llm-child cheapQuery structured outputs", () => {
  const base = (over: Partial<CheapQueryOptions>): CheapQueryOptions => {
    createHarness();
    writeFileSync(authPath(), JSON.stringify({ openrouter: apiKey() }));
    return { now: () => NOW, ...over };
  };

  const OK_SCHEMA = Type.Object({ ok: Type.Boolean() });
  const okLine = assistantLine(JSON.stringify({ ok: true }));
  const offSchemaLine = assistantLine(JSON.stringify({ ok: "nope" }));
  const notJsonLine = assistantLine("this is not json at all");
  const canonical = JSON.stringify({ ok: true });

  it("with host support, constrains decoding in one shot and skips the retry loop", async () => {
    const log: SpawnLog = { calls: 0, schemas: [] };
    const opts = base({
      schema: OK_SCHEMA,
      structuredOutput: () => true,
      spawn: scriptedSpawn([okLine], log),
    });
    expect(await cheapQuery("go", opts)).toBe(canonical);
    // Exactly one spawn, and the schema rode along for constrained decoding.
    expect(log.calls).toBe(1);
    expect(log.schemas[0]).toBe(OK_SCHEMA);
  });

  it("with host support, a schema-violating answer fails closed WITHOUT retrying", async () => {
    const log: SpawnLog = { calls: 0, schemas: [] };
    const opts = base({
      schema: OK_SCHEMA,
      structuredOutput: () => true,
      spawn: scriptedSpawn([offSchemaLine], log),
    });
    expect(await cheapQuery("go", opts)).toBeUndefined();
    expect(log.calls).toBe(1);
  });

  it("without host support, falls back to validate-and-retry and recovers on a later attempt", async () => {
    const log: SpawnLog = { calls: 0, schemas: [] };
    const opts = base({
      schema: OK_SCHEMA,
      structuredOutput: () => false,
      spawn: scriptedSpawn([notJsonLine, okLine], log),
    });
    expect(await cheapQuery("go", opts)).toBe(canonical);
    expect(log.calls).toBe(2);
    // The fallback never sends the schema flag — it validates client-side.
    expect(log.schemas[0]).toBeUndefined();
  });

  it("without host support, returns undefined after exhausting retries on persistent junk", async () => {
    const log: SpawnLog = { calls: 0, schemas: [] };
    const opts = base({
      schema: OK_SCHEMA,
      structuredOutput: () => false,
      spawn: scriptedSpawn([notJsonLine], log),
    });
    expect(await cheapQuery("go", opts)).toBeUndefined();
    expect(log.calls).toBe(2); // JSON_RETRY_ATTEMPTS
  });

  it("without host support, an off-schema answer is rejected the same as malformed JSON", async () => {
    const opts = base({
      schema: OK_SCHEMA,
      structuredOutput: () => false,
      spawn: scriptedSpawn([offSchemaLine]),
    });
    expect(await cheapQuery("go", opts)).toBeUndefined();
  });

  it("fallback salvages fenced JSON embedded in model prose", async () => {
    const fenced = assistantLine('Sure! ```json\n{"ok":true}\n``` all set');
    const opts = base({
      schema: OK_SCHEMA,
      structuredOutput: () => false,
      spawn: fakeSpawn(fenced),
    });
    expect(await cheapQuery("go", opts)).toBe(canonical);
  });
});

describe("core/llm-child cheapQuery failure ring", () => {
  // The ring is module-global, so tests assert on deltas / the newest entry
  // rather than absolute contents — prior tests in this file may have written it.
  const base = (auth: AuthMap, over: Partial<CheapQueryOptions>): CheapQueryOptions => {
    createHarness();
    writeFileSync(authPath(), JSON.stringify(auth));
    return { now: () => NOW, ...over };
  };

  it("records one failure with provider and reason when a resolved provider yields no answer", async () => {
    const before = recentCheapQueryFailures().length;
    const opts = base({ minimax: oauth() }, { spawn: fakeSpawn('{"type":"message_start"}') });
    expect(await cheapQuery("go", opts)).toBeUndefined();
    const ring = recentCheapQueryFailures();
    expect(ring.length).toBe(before + 1);
    expect(ring.at(-1)).toMatchObject({ provider: "minimax", reason: "parse", timestamp: NOW });
  });

  it("classifies a timed-out child as a timeout failure", async () => {
    const opts = base({ openrouter: apiKey() }, { spawn: hangingSpawn, timeoutMs: 5 });
    expect(await cheapQuery("go", opts)).toBeUndefined();
    expect(recentCheapQueryFailures().at(-1)).toMatchObject({
      provider: "openrouter",
      reason: "timeout",
    });
  });

  it("records nothing on a successful query", async () => {
    const before = recentCheapQueryFailures().length;
    const opts = base({ openrouter: apiKey() }, { spawn: fakeSpawn(assistantLine("done")) });
    expect(await cheapQuery("go", opts)).toBe("done");
    expect(recentCheapQueryFailures().length).toBe(before);
  });

  it("records nothing when no provider is authed (there is no attempt to attribute)", async () => {
    const before = recentCheapQueryFailures().length;
    expect(await cheapQuery("go", base({}, {}))).toBeUndefined();
    expect(recentCheapQueryFailures().length).toBe(before);
  });

  it("bounds the ring to the cap, evicting the oldest failures", async () => {
    const opts = base({ openrouter: apiKey() }, { spawn: fakeSpawn('{"type":"message_start"}') });
    const total = 25; // comfortably past RECENT_FAILURE_CAP (20)
    for (let t = 1; t <= total; t += 1) {
      expect(await cheapQuery("go", { ...opts, now: () => t })).toBeUndefined();
    }
    const ring = recentCheapQueryFailures();
    // Pushing >cap fresh failures fully flushes the ring: only the last 20 remain.
    expect(ring.length).toBe(20);
    expect(ring[0]?.timestamp).toBe(total - 20 + 1);
    expect(ring.at(-1)?.timestamp).toBe(total);
  });
});
