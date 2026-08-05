/**
 * Defensive per-key config read + doc `$schema`: `readExtConfig` (bad value →
 * default + warn-once, good value honored, never throws) and the generated
 * `profile.schema.json` (validates a sample, stays in sync, seeds a `$schema`
 * pointer into written profiles).
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Check } from "typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import {
  readExtConfig,
  resetExtConfigWarnings,
  type ConfigCoercers,
} from "../src/core/profile-config.ts";
import { readProfileDocument, writeProfileDocument } from "../src/core/profile.ts";
import { getAgentDir } from "../src/config.ts";
import { PROFILE_DOC_SCHEMA } from "../src/core/profile-schema.ts";
import { createHarness } from "../../../test/harness.ts";

/** The stored profile document path (what the root `profilePath` facade mapped to). */
function profilePath(name: string): string {
  return join(getAgentDir(), "profiles", `${name}.json`);
}

/** Read a stored profile body (what the root `readProfile` facade mapped to). */
function readProfile(name: string): Readonly<Record<string, unknown>> | undefined {
  return readProfileDocument(getAgentDir(), name);
}

/** Write a stored profile body (what the root `writeProfile` facade mapped to). */
function writeProfile(body: Readonly<Record<string, unknown>>): void {
  const name = typeof body["name"] === "string" ? body["name"] : "personal";
  writeProfileDocument(getAgentDir(), name, body);
}

interface SampleConfig {
  receipt: boolean;
  timeoutMs: number;
  label: string;
}

const DEFAULTS: SampleConfig = { receipt: true, timeoutMs: 60_000, label: "x" };

const WORKSPACE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const COERCERS: ConfigCoercers<SampleConfig> = {
  receipt: (r) => (typeof r === "boolean" ? r : undefined),
  timeoutMs: (r) => (typeof r === "number" ? r : undefined),
  label: (r) => (typeof r === "string" ? r : undefined),
};

function packageSourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...packageSourceFiles(path));
    else if (entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

function packageProfileBlocks(): string[] {
  const blocks = new Set<string>();
  const marker = "readProfileBlock(";
  for (const path of packageSourceFiles(join(WORKSPACE_ROOT, "packages/coding-agent/src"))) {
    const source = readFileSync(path, "utf8");
    let offset = 0;
    while (offset < source.length) {
      const index = source.indexOf(marker, offset);
      if (index === -1) break;
      offset = index + marker.length;
      if (source.slice(Math.max(0, index - 16), index).endsWith("function ")) continue;
      // Only string-literal block names declare a block; a dynamic key (the
      // scoped settings reader) is not a package-owned declaration.
      const literal = /,\s*"([a-z][\w-]*)"\s*,?\s*\)/iu.exec(source.slice(offset, offset + 500));
      if (literal !== null) blocks.add(literal[1]);
    }
  }
  return [...blocks].toSorted();
}

describe("core/profile readExtConfig", () => {
  afterEach(() => {
    resetExtConfigWarnings();
  });

  it("honors good values and leaves the rest defaulted", () => {
    const warns: string[] = [];
    const cfg = readExtConfig({ receipt: false, timeoutMs: 5 }, COERCERS, DEFAULTS, {
      onBadKey: (_m, key) => warns.push(key),
      scope: "sample",
    });
    expect(cfg).toEqual({ receipt: false, timeoutMs: 5, label: "x" });
    expect(warns).toEqual([]); // a merely-absent key is not a mistype
  });

  it("falls a bad value to its default AND warns once, naming the key", () => {
    const messages: string[] = [];
    const keys: string[] = [];
    const cfg = readExtConfig({ receipt: "yes", timeoutMs: 5 }, COERCERS, DEFAULTS, {
      onBadKey: (m, key) => {
        messages.push(m);
        keys.push(key);
      },
      scope: "verify",
    });
    // Bad key defaults; the valid sibling is still honored (per-key fault isolation).
    expect(cfg).toEqual({ receipt: true, timeoutMs: 5, label: "x" });
    expect(keys).toEqual(["receipt"]);
    expect(messages[0]).toContain("verify.receipt");
    expect(messages[0]).toContain('"yes"');
  });

  it("warns only once per key per session (dedupe)", () => {
    let count = 0;
    const read = () =>
      readExtConfig({ receipt: 1 }, COERCERS, DEFAULTS, {
        onBadKey: () => {
          count += 1;
        },
        scope: "verify",
      });
    read();
    read();
    read();
    expect(count).toBe(1);
  });

  it("scopes the dedupe so two blocks' same-named key each warn", () => {
    const seen: string[] = [];
    const onBadKey = (m: string): void => {
      seen.push(m);
    };
    readExtConfig({ receipt: "bad" }, COERCERS, DEFAULTS, { onBadKey, scope: "verify" });
    readExtConfig({ receipt: "bad" }, COERCERS, DEFAULTS, { onBadKey, scope: "drift" });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toContain("verify.receipt");
    expect(seen[1]).toContain("drift.receipt");
  });

  it("treats an explicit JSON null as a present-bad value (warns)", () => {
    const keys: string[] = [];
    const cfg = readExtConfig({ label: null }, COERCERS, DEFAULTS, {
      onBadKey: (_m, key) => keys.push(key),
      scope: "sample",
    });
    expect(cfg.label).toBe("x");
    expect(keys).toEqual(["label"]);
  });

  it("never throws on a non-object block — returns the full defaults, no warn", () => {
    const warns: string[] = [];
    const opts = { onBadKey: (_m: string, key: string): void => void warns.push(key) };
    expect(readExtConfig(undefined, COERCERS, DEFAULTS, opts)).toEqual(DEFAULTS);
    expect(readExtConfig(42, COERCERS, DEFAULTS, opts)).toEqual(DEFAULTS);
    expect(readExtConfig(null, COERCERS, DEFAULTS, opts)).toEqual(DEFAULTS);
    expect(readExtConfig("nope", COERCERS, DEFAULTS, opts)).toEqual(DEFAULTS);
    expect(warns).toEqual([]);
  });

  it("stays silent when no onBadKey is wired (still returns defaults)", () => {
    expect(readExtConfig({ receipt: "bad" }, COERCERS, DEFAULTS)).toEqual(DEFAULTS);
  });
});

describe("core/profile PROFILE_DOC_SCHEMA", () => {
  it("accepts a well-formed sample profile and permits unknown keys", () => {
    const sample = {
      model: "anthropic/claude",
      verify: { receipt: true, night: { start: 22, end: 7 } },
      drift: { classifier: false },
      hooks: { session_start: [{ command: "audit", args: ["--event"], gate: "blocking" }] },
      notepad: { enabled: false, threshold: 0.2 },
      somethingFutureNobodyDeclared: 123,
    };
    expect(Check(PROFILE_DOC_SCHEMA, sample)).toBe(true);
  });

  it("flags a declared field with the wrong value type (the editor hint)", () => {
    expect(Check(PROFILE_DOC_SCHEMA, { verify: { receipt: "not-a-bool" } })).toBe(false);
  });

  it("covers every profile block the consolidation touches", () => {
    const props = (PROFILE_DOC_SCHEMA as { properties: Record<string, unknown> }).properties;
    const blocks = [
      "verify",
      "scratch",
      "outclean",
      "loopguard",
      "drift",
      "scope",
      "playbook",
      "plan",
      "cacheaudit",
      "approval",
      "sandbox",
      "osc",
      "codegraph",
      "web",
      "codeIntel",
      "debug",
      "providers",
      "openrouter",
      "subagents",
    ];
    for (const block of blocks) expect(props).toHaveProperty(block);
  });

  it("declares every package-owned profile block for forward schema coverage", () => {
    const props = (PROFILE_DOC_SCHEMA as { properties: Record<string, unknown> }).properties;
    const blocks = packageProfileBlocks();
    expect(blocks).toEqual([
      "approval",
      "bash",
      "bashTimeout",
      "budget",
      "commands",
      "compaction",
      "digest",
      "ext",
      "extensions",
      "hooks",
      "inclean",
      "loopguard",
      "notepad",
      "outclean",
      "read",
      "toolresult",
    ]);
    for (const block of blocks) expect(props).toHaveProperty(block);
  });

  it("does not make optional external-account settings part of core config", () => {
    const props = (PROFILE_DOC_SCHEMA as { properties: Record<string, unknown> }).properties;
    expect(props).not.toHaveProperty("atlassian");
  });

  it("declares every statusline pack key for editor autocomplete + typo hints", () => {
    const full = {
      statusline: {
        tempo: true,
        latency: true,
        usageLimit: true,
        contextMeter: false,
        follow: true,
        egress: true,
        thresholds: { usage: { warn: 80, critical: 95 }, context: { warn: 60 } },
      },
    };
    expect(Check(PROFILE_DOC_SCHEMA, full)).toBe(true);
    // a mistyped declared value IS flagged by the editor schema…
    expect(Check(PROFILE_DOC_SCHEMA, { statusline: { latency: "yes" } })).toBe(false);
    expect(
      Check(PROFILE_DOC_SCHEMA, { statusline: { thresholds: { usage: { warn: "80" } } } }),
    ).toBe(false);
  });

  it("requires nothing — a permissive doc schema never rejects on missing fields", () => {
    expect(Check(PROFILE_DOC_SCHEMA, {})).toBe(true);
    expect((PROFILE_DOC_SCHEMA as { required?: unknown }).required).toBeUndefined();
  });

  it("keeps the committed profile.schema.json in sync (run npm run gen:schema)", () => {
    const committed = JSON.parse(readFileSync(join(WORKSPACE_ROOT, "profile.schema.json"), "utf8"));
    const fromSource = JSON.parse(JSON.stringify(PROFILE_DOC_SCHEMA));
    expect(committed).toEqual(fromSource);
  });
});

describe("core/profile writeProfile round-trip", () => {
  it("writes the document and round-trips it through readProfile", () => {
    createHarness();
    writeProfile({ name: "work", permissions: "strict", verify: { receipt: false } });
    // The writer persists the body verbatim — no injected editor pointer.
    const raw = JSON.parse(readFileSync(profilePath("work"), "utf8"));
    expect(raw["$schema"]).toBeUndefined();
    const profile = readProfile("work");
    expect(profile?.name).toBe("work");
    expect(profile?.permissions).toBe("strict");
    expect(profile?.verify).toEqual({ receipt: false });
  });

  it("a mistyped statusline value never invalidates the whole profile (fault isolation)", () => {
    createHarness();
    writeProfile({ name: "work", theme: "maple" });
    // hand-corrupt one statusline value — the document reader passes the block
    // through untouched (value-type enforcement lives in the diagnostics layer).
    const raw = JSON.parse(readFileSync(profilePath("work"), "utf8")) as Record<string, unknown>;
    raw["statusline"] = { tempo: "yes", latency: true };
    writeFileSync(profilePath("work"), `${JSON.stringify(raw, null, 2)}\n`);
    const profile = readProfile("work");
    expect(profile?.theme).toBe("maple"); // profile survives — theme not zeroed
    expect(profile?.statusline).toEqual({ tempo: "yes", latency: true }); // passed through
  });

  it("does not duplicate or drop fields on a round-trip re-write", () => {
    createHarness();
    writeProfile({ name: "work", model: "anthropic/claude" });
    const first = readProfile("work");
    expect(first).toBeDefined();
    if (first !== undefined) writeProfile(first);
    const text = readFileSync(profilePath("work"), "utf8");
    expect(text.match(/\$schema/g)).toBeNull();
    expect(JSON.parse(text)).toEqual(first);
  });
});
