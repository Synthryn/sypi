/**
 * jardopi-redact — read secrets, mask their VALUES before the model sees them
 * (PLAN ext #13, Decision4 SEC1-6).
 *
 * Flow:
 *  1. tool_result — mask secret-shaped values in Read/cat output with core's
 *     deterministic shape-preserving fakes (SEC2). The model sees structure
 *     (which keys exist) but never a real literal (SEC4, one-way).
 *  2. A session-only fake→real map is accumulated (SEC2 note). It is NEVER
 *     persisted and NEVER placed in model context — no reveal tool exists.
 *  3. tool_call on bash — (a) load real KEY=VALUE pairs from the project's
 *     .env into the command's env so `$GOOGLE_API_KEY` resolves to the REAL
 *     key at exec time (SEC4); (b) swap any pasted fake literal back to its
 *     real value at exec time only (the guardrail), so a curl works whether
 *     the model used `$VAR` or accidentally pasted the fake.
 *
 * Permissions passes secret files through to us (SEC5); we own the masking.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  entropy,
  isSecretFile,
  jardopiHome,
  maskContent,
  maskValue,
  parseDotenv,
} from "../../core/index.ts";

/** The session-only fake→real map. Never persisted, never shown to the model. */
export class SecretVault {
  private readonly fakeToReal = new Map<string, string>();

  ingest(map: Map<string, string>): void {
    for (const [fake, real] of map) this.fakeToReal.set(fake, real);
  }

  get size(): number {
    return this.fakeToReal.size;
  }

  /** Swap any known fake literal back to its real value. Longest-first so a
   *  fake that is a substring of another cannot mask the longer swap. */
  deswap(text: string): string {
    let out = text;
    const fakes = [...this.fakeToReal.keys()].toSorted((a, b) => b.length - a.length);
    for (const fake of fakes) {
      if (out.includes(fake)) {
        out = out.split(fake).join(this.fakeToReal.get(fake) ?? fake);
      }
    }
    return out;
  }
}

/** Extract the file path a Read/cat-style tool result refers to. */
function pathFromInput(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const record = input as Record<string, unknown>;
  const path = record["path"] ?? record["file"] ?? record["filePath"];
  return typeof path === "string" ? path : undefined;
}

/** A text content block — the only block kind we transform. */
interface TextBlock {
  type: "text";
  text: string;
  textSignature?: string;
}
/** An image content block — passed through untouched (representative non-text). */
interface ImageBlock {
  type: "image";
  data: string;
  mimeType: string;
}
type ContentBlock = TextBlock | ImageBlock;

function isTextBlock(block: unknown): block is TextBlock {
  return (
    typeof block === "object" &&
    block !== null &&
    "type" in block &&
    (block as { type: unknown }).type === "text" &&
    "text" in block &&
    typeof (block as { text: unknown }).text === "string"
  );
}

interface RedactedBlocks {
  content: ContentBlock[];
  map: Map<string, string>;
  hadText: boolean;
}

/** Unambiguous marker wrapped around every masked value so it reads as obviously
 *  synthetic (T-177). `secret_token=lvhywx4` (mistaken for a real literal) →
 *  `secret_token=[redacted:lvhywx4]`. */
const MARKER_OPEN = "[redacted:";
const MARKER_CLOSE = "]";

/** Escape a fake literal for use inside a RegExp alternation. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Wrap each shape-preserving fake produced by core's `maskContent` in a
 * `[redacted:…]` marker (T-177). The model formerly saw a bare fake that looked
 * like a genuine secret and confabulated explanations over it; the marker makes
 * the value unmistakably synthetic while keeping core's deterministic derivation
 * intact — same secret → same fake → same marker within a session.
 *
 * Returns the marked text plus a marker→real map for the exec-time de-swap: the
 * model only ever sees (and therefore only ever pastes) the marker, so the vault
 * is keyed on markers, not bare fakes.
 */
function wrapMarkers(
  masked: string,
  fakeToReal: Map<string, string>,
): { text: string; markerMap: Map<string, string> } {
  const markerMap = new Map<string, string>();
  if (fakeToReal.size === 0) return { text: masked, markerMap };
  // Longest fake first so a fake that is a substring of another is wrapped as
  // the longer match. A single /g replace never re-scans its own output, so the
  // marker can never nest inside another marker.
  const fakes = [...fakeToReal.keys()].toSorted((a, b) => b.length - a.length);
  for (const fake of fakes) {
    const real = fakeToReal.get(fake);
    if (real !== undefined) markerMap.set(`${MARKER_OPEN}${fake}${MARKER_CLOSE}`, real);
  }
  const pattern = new RegExp(fakes.map(escapeRegExp).join("|"), "g");
  const text = masked.replace(pattern, (match) => `${MARKER_OPEN}${match}${MARKER_CLOSE}`);
  return { text, markerMap };
}

/**
 * Entropy secondary signal (T-252, gitleaks-style). core's `maskContent` catches
 * named-pattern and secret-key values; this catches the residue — a bare
 * high-entropy token with no secret-shaped key and no known prefix. The bar sits
 * deliberately above hex/decimal: a 40-char hex hash tops out at 4 bits/char, so
 * a git SHA in `git log` output must never trip it — only base32/base64-class
 * tokens (~4.5-6 bits/char) do. Both a letter and a digit are required to keep
 * ordinary identifiers out, and an upper length bound keeps embedded base64
 * assets (data URIs, minified bundles) from being mangled.
 */
const ENTROPY_MIN_LEN = 20;
const ENTROPY_MAX_LEN = 256;
const ENTROPY_MIN_BITS = 4.3;

/** Candidate secret token for the entropy + session-recurrence passes. The
 *  6-char floor matches core's masked-value minimum, so a short secret-key value
 *  redacted once is still recognised when it recurs bare later. `=` is a boundary
 *  (never part of a token) so a `KEY=fake` assignment is not re-scanned as one
 *  blob — the key stays intact and only the value side is a candidate. */
const TOKEN_RE = /[A-Za-z0-9+/_-]{6,}/g;

function looksHighEntropy(token: string): boolean {
  if (token.length < ENTROPY_MIN_LEN || token.length > ENTROPY_MAX_LEN) return false;
  if (!/[0-9]/.test(token) || !/[A-Za-z]/.test(token)) return false;
  return entropy(token) >= ENTROPY_MIN_BITS;
}

/**
 * Session-scoped secret memory (T-252). Stores only a SHA-256 hash of each
 * redacted value — never plaintext, never persisted (L3-clean). A value redacted
 * once (even by a context-dependent secret-key heuristic) is recognised and
 * re-redacted wherever it recurs later in the session, closing "redacted on line
 * 10, leaked on line 400". Masking is deterministic (`maskValue`), so a
 * recurrence reproduces the same fake without the fake being stored.
 */
export class SecretMemory {
  private readonly hashes = new Set<string>();
  /** Recorded value lengths — a cheap gate so only same-length tokens are hashed. */
  private readonly lengths = new Set<number>();

  private static hash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }

  remember(value: string): void {
    if (value.length === 0) return;
    this.hashes.add(SecretMemory.hash(value));
    this.lengths.add(value.length);
  }

  /** Has this exact value been redacted earlier this session? */
  recalls(value: string): boolean {
    if (!this.lengths.has(value.length)) return false;
    return this.hashes.has(SecretMemory.hash(value));
  }

  get size(): number {
    return this.hashes.size;
  }
}

/**
 * Known-safe suppressions (T-252, lower priority). `values` are exact literals;
 * `patterns` are RegExp sources tested against the whole candidate. An allowlisted
 * value is never masked and is never entered into secret memory, so it also never
 * arms a later recurrence mask — the allowlist is authoritative over every signal.
 */
export class Allowlist {
  private readonly values: Set<string>;
  private readonly patterns: RegExp[];

  constructor(values: Iterable<string> = [], patterns: Iterable<string> = []) {
    this.values = new Set(values);
    this.patterns = [];
    for (const source of patterns) {
      try {
        this.patterns.push(new RegExp(source));
      } catch {
        // malformed pattern — ignore rather than break redaction
      }
    }
  }

  allows(value: string): boolean {
    if (this.values.has(value)) return true;
    return this.patterns.some((re) => re.test(value));
  }
}

/** Coerce an unknown JSON field to a string[] (dropping non-strings). */
function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * Load the optional allowlist from `~/.pi/agent/jardopi/redact-allowlist.json`
 * (global, never the repo — L3; read-only, never created). Absent or malformed
 * config yields an empty allowlist so redaction fails safe (nothing suppressed).
 */
export function loadAllowlist(): Allowlist {
  const path = join(jardopiHome(), "redact-allowlist.json");
  if (!existsSync(path)) return new Allowlist();
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return new Allowlist();
    const record = parsed as Record<string, unknown>;
    return new Allowlist(stringArray(record["values"]), stringArray(record["patterns"]));
  } catch {
    return new Allowlist();
  }
}

/**
 * Secondary redaction beyond core's `maskContent` (T-252). Runs on already-masked
 * text, so core's fakes are skipped via `map.has`. In order: (0) restore any
 * allowlisted value core masked; (1) mask exact recurrences of session-known
 * secrets; (2) mask residual high-entropy tokens. Mutates `map` (fake→real) in
 * place and records every surviving real into `memory` so it re-redacts on
 * recurrence later.
 */
function maskSecondary(
  masked: string,
  map: Map<string, string>,
  memory: SecretMemory,
  allow: Allowlist,
): string {
  // (0) Allowlist restore — undo any core mask of a known-safe value. Longest
  // fake first so a fake that is a substring of another cannot mis-restore.
  const restorable = [...map]
    .filter(([, real]) => allow.allows(real))
    .toSorted(([a], [b]) => b.length - a.length);
  let out = masked;
  for (const [fake, real] of restorable) {
    out = out.split(fake).join(real);
    map.delete(fake);
  }
  // Spans already covered by an existing composite fake (e.g. a core-masked
  // JWT keeps its dots, so a fake like AAA.BBB.CCC spans separators TOKEN_RE
  // splits on). Re-masking a segment inside one corrupts the fake and breaks
  // the vault round-trip, so those offsets are skipped below.
  const fakeSpans: Array<[number, number]> = [];
  for (const fake of map.keys()) {
    let at = out.indexOf(fake);
    while (at !== -1) {
      fakeSpans.push([at, at + fake.length]);
      at = out.indexOf(fake, at + fake.length);
    }
  }
  const insideFake = (start: number, end: number): boolean =>
    fakeSpans.some(([s, e]) => start >= s && end <= e);
  // (1) session recurrence + (2) entropy, over the remaining tokens.
  out = out.replace(TOKEN_RE, (token: string, offset: number) => {
    if (insideFake(offset, offset + token.length)) return token; // segment of a fake
    if (map.has(token)) return token; // a fake we just produced — never re-mask
    if (allow.allows(token)) return token;
    if (memory.recalls(token) || looksHighEntropy(token)) {
      const fake = maskValue(token);
      map.set(fake, token);
      return fake;
    }
    return token;
  });
  // Arm recurrence memory with every surviving real (allowlisted ones already
  // dropped above, so they are never remembered).
  for (const real of map.values()) memory.remember(real);
  return out;
}

/**
 * Mask secret VALUES in every TEXT block while passing NON-text blocks (image,
 * etc.) through unchanged and in order. Never flatten the content — image blocks
 * must survive redaction intact (T-154 / D2-11).
 */
function redactBlocks(content: unknown, memory: SecretMemory, allow: Allowlist): RedactedBlocks {
  const blocks: unknown[] =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? content
        : [];
  const map = new Map<string, string>();
  let hadText = false;
  const out = blocks.map((block): ContentBlock => {
    if (isTextBlock(block)) {
      hadText = true;
      const { masked, map: blockMap } = maskContent(block.text);
      const secondary = maskSecondary(masked, blockMap, memory, allow);
      const { text, markerMap } = wrapMarkers(secondary, blockMap);
      for (const [marker, real] of markerMap) map.set(marker, real);
      return { ...block, text };
    }
    // Non-text block (image, etc.) — pass through untouched.
    return block as ContentBlock;
  });
  return { content: out, map, hadText };
}

/** Collect real KEY=VALUE pairs from the project's dotenv files. */
export function loadProjectEnv(cwd: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [".env", ".env.local"]) {
    const path = join(cwd, name);
    if (existsSync(path)) {
      try {
        Object.assign(env, parseDotenv(readFileSync(path, "utf8")));
      } catch {
        // unreadable dotenv — skip
      }
    }
  }
  return env;
}

interface ToolResultEvent {
  toolName: string;
  input: unknown;
  content: unknown;
}

interface BashCallEvent {
  toolName: string;
  input: Record<string, unknown>;
}

export default function (pi: ExtensionAPI): void {
  const vault = new SecretVault();
  const memory = new SecretMemory();
  // Allowlist is read once, lazily, so a config file written after load (or at
  // session start) is still picked up on the first tool_result.
  let allowlist: Allowlist | undefined;
  const allow = (): Allowlist => (allowlist ??= loadAllowlist());

  // 1. Mask secret values in tool output before the model sees them.
  pi.on("tool_result", async (event, _ctx) => {
    const typed = event as unknown as ToolResultEvent;
    const path = pathFromInput(typed.input);
    const { content, map, hadText } = redactBlocks(typed.content, memory, allow());
    if (!hadText) return undefined;

    // Mask when the file is a known secret store OR any secret-shaped value
    // appears in the content (layered detection, SEC3).
    const isSecretPath = path !== undefined && isSecretFile(path);
    if (map.size === 0 && !isSecretPath) return undefined;
    vault.ingest(map);
    return { content };
  });

  // Note: manual `!cat .env` output goes to the user's own terminal, not the
  // model's context, and the user explicitly asked to see it — so it is left
  // unmasked on purpose. Only model-visible tool_result output is masked.

  // 2. At bash exec time: inject real env + de-swap fake literals to real.
  pi.on("tool_call", async (event, ctx) => {
    const typed = event as unknown as BashCallEvent;
    if (typed.toolName !== "bash") return undefined;
    const command = typed.input["command"];
    if (typeof command !== "string") return undefined;

    const cwd = (ctx as { cwd: string }).cwd;

    // (a) real .env → command env so `$VAR` resolves to the real key.
    const realEnv = loadProjectEnv(cwd);
    if (Object.keys(realEnv).length > 0) {
      const existing = typed.input["env"];
      typed.input["env"] = {
        ...(typeof existing === "object" && existing !== null
          ? (existing as Record<string, string>)
          : {}),
        ...realEnv,
      };
    }

    // (b) guardrail: swap any pasted fake literal back to the real value.
    if (vault.size > 0) {
      const swapped = vault.deswap(command);
      if (swapped !== command) typed.input["command"] = swapped;
    }
    return undefined;
  });
}
