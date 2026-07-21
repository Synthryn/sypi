/**
 * jardopi-core/lazy — gate-before-import startup fast path (T-304).
 *
 * Pi's host loader eagerly `jiti.import`s every path in the `pi.extensions`
 * manifest, so with 67 extensions every session paid the full transpile+eval
 * cost even for extensions the active profile disables. The manifest therefore
 * points at per-extension `entry.ts` stubs; each stub calls
 * {@link lazyExtension}, which checks the active profile's extension gate
 * BEFORE dynamically importing the real `index.ts`. A disabled extension's
 * module graph is never transpiled or evaluated. Runtime laziness only — no
 * build step (L7).
 *
 * This module is deliberately DEPENDENCY-FREE (node builtins + a type-only
 * host import): it is transpiled once per extension stub, so pulling the core
 * barrel here would re-create the exact cost it exists to remove. It carries a
 * minimal, fail-open replica of `core/profile.ts` gate reading
 * (`activeProfile` -> `readProfile(...).extensions` -> `gateAllows`); keep the
 * two in sync when gate semantics change. The boundaries script carves out
 * `../../core/lazy.ts` as the one allowed deep core import for this reason.
 *
 * Semantics:
 *  - Fail-open: any read/parse error means "enabled" — a broken profile file
 *    must never dark-launch a session with extensions missing.
 *  - `jardopi-profile` is never gated (mirrors `disabledExtensionsFor`): the
 *    gate is edited through its board, so gating it would lock the user out.
 *  - Seeding survives gating: a disabled extension's factory never runs, so
 *    its `session_start` seeder is skipped for that session. Seeding is
 *    idempotent write-if-absent on EVERY session start (L10), so when the
 *    extension is re-enabled the next session seeds anything still missing —
 *    nothing is lost, seeding is merely deferred while disabled.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Shape of a real extension module as loaded by an entry stub. */
export interface LazyExtensionModule {
  default: (pi: ExtensionAPI) => void | Promise<void>;
}

/** The one extension the gate never disables (it edits the gate). */
const UNGATEABLE = "jardopi-profile";

/** Replica of `core/paths.agentDir` (env override, else `~/.pi/agent`). */
function lazyAgentDir(): string {
  const override = process.env["PI_CODING_AGENT_DIR"];
  if (override !== undefined && override !== "") return override;
  return join(homedir(), ".pi", "agent");
}

/** Best-effort JSON object read; undefined on any failure (fail-open). */
function readJsonObject(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // absent, unreadable, or mid-write — treat as no data
  }
  return undefined;
}

/** Replica of `core/profile.activeProfile`: project pin -> state.json -> "personal". */
function lazyActiveProfile(cwd: string, home: string): string {
  try {
    const pin = join(cwd, ".pi", "jardopi", "profile");
    if (existsSync(pin)) {
      const name = readFileSync(pin, "utf8").trim();
      if (name !== "") return name;
    }
  } catch {
    // unreadable pin — fall through to global state
  }
  const state = readJsonObject(join(home, "state.json"));
  const active = state?.["activeProfile"];
  return typeof active === "string" && active !== "" ? active : "personal";
}

/** A `ToggleGate` field coerced defensively; undefined when absent/mistyped. */
function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? value
    : undefined;
}

/**
 * Is `name` enabled under the active profile's extension gate? Replica of
 * `core/profile.isEnabled` semantics: no gate / empty gate / any read failure
 * means yes; an `enabled` whitelist wins over a `disabled` blacklist.
 */
export function extensionEnabled(name: string, cwd: string = process.cwd()): boolean {
  if (name === UNGATEABLE) return true;
  const home = join(lazyAgentDir(), "jardopi");
  const profile = readJsonObject(join(home, "profiles", `${lazyActiveProfile(cwd, home)}.json`));
  const gate = profile?.["extensions"];
  if (typeof gate !== "object" || gate === null) return true;
  const enabled = stringArray((gate as Record<string, unknown>)["enabled"]);
  if (enabled !== undefined) return enabled.includes(name);
  const disabled = stringArray((gate as Record<string, unknown>)["disabled"]);
  if (disabled !== undefined) return !disabled.includes(name);
  return true;
}

/**
 * Entry-stub body: load and activate the real extension module only when the
 * active profile enables it. `load` must be a `() => import("./index.ts")`
 * thunk so jiti transpiles the real module strictly on demand.
 */
export async function lazyExtension(
  pi: ExtensionAPI,
  name: string,
  load: () => Promise<LazyExtensionModule>,
): Promise<void> {
  if (!extensionEnabled(name)) return;
  const mod = await load();
  await mod.default(pi);
}
