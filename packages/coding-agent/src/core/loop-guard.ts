import { readProfileBlock } from "./profile.ts";
import { sessionCost } from "./session-usage.ts";
import type {
  AuthorityDecider,
  AuthorityRequest,
  AuthorityVerdict,
  ToolAuthority,
} from "./tool-authority.ts";
import { registerMandatoryAuthorityDecider } from "./tool-authority.ts";

export interface LoopGuardConfig {
  readonly window: number;
  readonly repeatLimit: number;
}

export const DEFAULT_LOOP_GUARD_CONFIG: LoopGuardConfig = {
  window: 12,
  repeatLimit: 3,
};

export interface LoopGuardOptions {
  readonly agentDir: string;
  readonly getSessionEntries: () => readonly unknown[];
  readonly isUsingOAuth: (provider: string) => boolean;
}

export interface LoopGuardDecider extends AuthorityDecider {
  resetSession(): void;
}

interface LoopDetector {
  check(signature: string): boolean;
}

interface SpendMeter {
  spend(
    entries: readonly unknown[],
    isOAuth: (provider: string, modelId: string) => boolean,
  ): number;
  reset(): void;
}

const READ_FAMILY = new Set(["read", "grep", "glob", "list"]);

function normalizeString(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function canonicalize(value: unknown): string {
  if (typeof value === "string") return normalizeString(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .toSorted()
    .map((key) => `${key}:${canonicalize(record[key])}`)
    .join(",")}}`;
}

export function loopGuardSignature(tool: string, args: unknown): string {
  const input = `${tool}\u0000${canonicalize(args)}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function createLoopDetector(window: number, repeatLimit: number): LoopDetector {
  const recent: string[] = [];
  return {
    check(signature): boolean {
      let prior = 0;
      for (const seen of recent) {
        if (seen === signature) prior += 1;
      }
      recent.push(signature);
      if (recent.length > window) recent.shift();
      return prior + 1 >= repeatLimit;
    },
  };
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function readConfig(request: AuthorityRequest, agentDir: string): LoopGuardConfig {
  const block = readProfileBlock(
    {
      cwd: request.cwd,
      agentDir,
      projectTrusted: request.projectTrusted === true,
    },
    "loopguard",
  );
  const window = positiveInteger(block?.["window"]) ?? DEFAULT_LOOP_GUARD_CONFIG.window;
  const repeatLimit =
    positiveInteger(block?.["repeatLimit"]) ?? DEFAULT_LOOP_GUARD_CONFIG.repeatLimit;
  const highestReachable = window + 1;
  if (repeatLimit <= highestReachable) return { window, repeatLimit };
  request.notify(
    `loopguard: repeat limit ${repeatLimit} exceeds the ${window}-call window and could never fire - clamped to ${highestReachable}`,
    "warning",
  );
  return { window, repeatLimit: highestReachable };
}

function readBudgetCap(request: AuthorityRequest, agentDir: string): number | undefined {
  return positiveNumber(
    readProfileBlock(
      {
        cwd: request.cwd,
        agentDir,
        projectTrusted: request.projectTrusted === true,
      },
      "loopguard",
    )?.["budgetUsd"],
  );
}

function createSpendMeter(): SpendMeter {
  let cursor = 0;
  let accumulated = 0;
  return {
    spend(entries, isOAuth): number {
      if (entries.length < cursor) {
        cursor = 0;
        accumulated = 0;
      }
      if (entries.length > cursor) {
        accumulated += sessionCost(entries.slice(cursor), isOAuth) ?? 0;
        cursor = entries.length;
      }
      return accumulated;
    },
    reset(): void {
      cursor = 0;
      accumulated = 0;
    },
  };
}

function repeatReason(tool: string, repeatLimit: number): string {
  return (
    `loopguard: this \`${tool}\` call repeats one you already made ${repeatLimit - 1}+ times this session; ` +
    "its result is already in your transcript"
  );
}

function budgetReason(spentUsd: number, capUsd: number): string {
  return `loopguard: session spend is about $${spentUsd.toFixed(2)}, at or over the $${capUsd.toFixed(2)} profile cap`;
}

export function createLoopGuardDecider(options: LoopGuardOptions): LoopGuardDecider {
  let detector: LoopDetector | undefined;
  let repeatLimit = DEFAULT_LOOP_GUARD_CONFIG.repeatLimit;
  const spendMeter = createSpendMeter();

  return {
    name: "loopguard",
    async decide(request): Promise<AuthorityVerdict> {
      const cap = readBudgetCap(request, options.agentDir);
      if (cap !== undefined) {
        const spent = spendMeter.spend(options.getSessionEntries(), (provider) =>
          options.isUsingOAuth(provider),
        );
        if (spent >= cap) {
          return {
            outcome: "reject",
            gate: "correctness",
            reason: budgetReason(spent, cap),
            remedy:
              "tell the user; they can raise or clear loopguard.budgetUsd in the active profile",
          };
        }
      }

      if (READ_FAMILY.has(request.tool)) return { outcome: "allow" };
      if (detector === undefined) {
        const config = readConfig(request, options.agentDir);
        repeatLimit = config.repeatLimit;
        detector = createLoopDetector(config.window, config.repeatLimit);
      }
      if (!detector.check(loopGuardSignature(request.tool, request.args)))
        return { outcome: "allow" };
      return {
        outcome: "reject",
        gate: "correctness",
        reason: repeatReason(request.tool, repeatLimit),
        remedy: "reuse the earlier result, change the arguments or tool, or ask the user",
      };
    },
    resetSession(): void {
      detector = undefined;
      repeatLimit = DEFAULT_LOOP_GUARD_CONFIG.repeatLimit;
      spendMeter.reset();
    },
  };
}

export function installLoopGuard(
  authority: ToolAuthority,
  options: LoopGuardOptions,
): LoopGuardDecider {
  const decider = createLoopGuardDecider(options);
  registerMandatoryAuthorityDecider(authority, decider);
  return decider;
}
