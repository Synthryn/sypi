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

function textFromContent(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((part) =>
        typeof part === "object" && part !== null && "text" in part
          ? String((part as { text: unknown }).text)
          : "",
      )
      .filter((t) => t !== "");
    return parts.length > 0 ? parts.join("") : undefined;
  }
  return undefined;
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
    const text = textFromContent(typed.content);
    if (text === undefined) return undefined;

    // Mask when the file is a known secret store OR any secret-shaped value
    // appears in the content (layered detection, SEC3).
    const isSecretPath = path !== undefined && isSecretFile(path);
    const { masked, map } = maskContent(text);
    if (map.size === 0 && !isSecretPath) return undefined;
    vault.ingest(map);
    return { content: [{ type: "text", text: masked }] };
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
