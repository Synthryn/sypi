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
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isSecretFile, maskContent, parseDotenv } from "../../core/index.ts";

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
 * Mask secret VALUES in every TEXT block while passing NON-text blocks (image,
 * etc.) through unchanged and in order. Never flatten the content — image blocks
 * must survive redaction intact (T-154 / D2-11).
 */
function redactBlocks(content: unknown): RedactedBlocks {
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
      const { text, markerMap } = wrapMarkers(masked, blockMap);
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

  // 1. Mask secret values in tool output before the model sees them.
  pi.on("tool_result", async (event, _ctx) => {
    const typed = event as unknown as ToolResultEvent;
    const path = pathFromInput(typed.input);
    const { content, map, hadText } = redactBlocks(typed.content);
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
