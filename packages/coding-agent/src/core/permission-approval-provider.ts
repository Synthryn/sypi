import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Check } from "typebox/value";
import { Type } from "typebox";
import { clampPosture } from "./tool-authority.ts";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";
import type { PermissionQuery } from "./permission-rules.ts";
import { resolvePermissionProfile } from "./permission-profile.ts";
import type {
  PermissionApprovalHost,
  PermissionApprovalOperation,
  PermissionApprovalResult,
} from "./permission-approval-host.ts";

export type PermissionPosture = "suggest" | "copilot" | "autopilot";
export interface PermissionApprovalConfig {
  readonly posture: PermissionPosture;
  readonly autoApprove: readonly string[];
}
export const DEFAULT_PERMISSION_APPROVAL: PermissionApprovalConfig = {
  posture: "suggest",
  autoApprove: [],
};

const POSTURE_SCHEMA = Type.Union([
  Type.Literal("suggest"),
  Type.Literal("copilot"),
  Type.Literal("autopilot"),
]);
const APPROVAL_SCHEMA = Type.Object({
  posture: Type.Optional(POSTURE_SCHEMA),
  autoApprove: Type.Optional(Type.Array(Type.String())),
});

/** Host-owned, trust-gated approval settings; invalid data never widens approval. */
export function readPermissionApprovalConfig(
  options: EffectiveProfileOptions,
): PermissionApprovalConfig {
  const block = readProfileBlock(options, "approval");
  if (block === undefined || !Check(APPROVAL_SCHEMA, block)) return DEFAULT_PERMISSION_APPROVAL;
  return {
    posture: clampPosture(
      block.posture ?? DEFAULT_PERMISSION_APPROVAL.posture,
    ) as PermissionPosture,
    autoApprove: block.autoApprove ?? DEFAULT_PERMISSION_APPROVAL.autoApprove,
  };
}

export type PermissionReplyDecision = "allow" | "deny";
export const PERMISSION_REPLY_REQUEST = "sypi.perm.request";
export const PERMISSION_REPLY = "sypi.perm.reply";
const REPLY_SCHEMA = Type.Object({
  type: Type.Literal(PERMISSION_REPLY),
  id: Type.String(),
  decision: Type.Union([Type.Literal("allow"), Type.Literal("deny")]),
});

export interface PermissionReplyChannel {
  request(query: PermissionQuery): Promise<PermissionReplyDecision>;
}
export interface PermissionReplyChannelOptions {
  readonly replyDir: string;
  readonly write: (line: string) => void;
  readonly timeoutMs: number;
  readonly pollMs?: number;
  readonly readReply?: (id: string) => string | undefined;
  readonly scheduleDeadline?: (callback: () => void, ms: number) => () => void;
  readonly schedulePoll?: (callback: () => void, ms: number) => () => void;
  readonly nextId?: () => string;
}

function readReplyFile(replyDir: string): (id: string) => string | undefined {
  return (id) => {
    const path = join(replyDir, `${id}.json`);
    if (!existsSync(path)) return undefined;
    try {
      const text = readFileSync(path, "utf8");
      try {
        unlinkSync(path);
      } catch {
        /* consumed reply may already be gone */
      }
      return text;
    } catch {
      return undefined; /* unreadable reply fails closed through timeout */
    }
  };
}

function deadline(callback: () => void, ms: number): () => void {
  const timer = setTimeout(callback, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}
function poll(callback: () => void, ms: number): () => void {
  const timer = setInterval(callback, ms);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** Child-to-owner approval transport. Bad, missing, or late replies deny. */
export function createPermissionReplyChannel(
  options: PermissionReplyChannelOptions,
): PermissionReplyChannel {
  const readReply = options.readReply ?? readReplyFile(options.replyDir);
  const scheduleDeadline = options.scheduleDeadline ?? deadline;
  const schedulePoll = options.schedulePoll ?? poll;
  let count = 0;
  const nextId = options.nextId ?? (() => `perm-${(count += 1)}`);
  return {
    request: (query) =>
      new Promise((resolve) => {
        const id = nextId();
        options.write(`${JSON.stringify({ type: PERMISSION_REPLY_REQUEST, id, query })}\n`);
        let settled = false;
        let cancelPoll: (() => void) | undefined;
        let cancelDeadline: (() => void) | undefined;
        const settle = (value: PermissionReplyDecision): void => {
          if (settled) return;
          settled = true;
          cancelPoll?.();
          cancelDeadline?.();
          resolve(value);
        };
        const check = (): void => {
          const text = readReply(id);
          if (text === undefined) return;
          try {
            const value: unknown = JSON.parse(text);
            if (Check(REPLY_SCHEMA, value) && value.id === id) settle(value.decision);
          } catch {
            /* malformed reply waits for deny deadline */
          }
        };
        cancelPoll = schedulePoll(check, options.pollMs ?? 50);
        cancelDeadline = scheduleDeadline(() => settle("deny"), options.timeoutMs);
      }),
  };
}

/** Build the internal provider needed by permission-authority construction. */
export function createPermissionApprovalProvider(
  options: EffectiveProfileOptions & { readonly replyChannel?: PermissionReplyChannel },
): {
  readonly config: () => PermissionApprovalConfig;
  readonly requestOwner: (query: PermissionQuery) => Promise<PermissionReplyDecision> | undefined;
} {
  return {
    config: () => readPermissionApprovalConfig(options),
    requestOwner: (query) => options.replyChannel?.request(query),
  };
}

export interface PermissionApprovalHostOptions {
  readonly cwd: string;
  readonly agentDir: string;
  readonly isProjectTrusted: () => boolean;
  readonly autoApprove?: (
    operation: Extract<PermissionApprovalOperation, { readonly op: "autoApprove" }>,
  ) => unknown;
  readonly prompt?: (
    operation: Extract<PermissionApprovalOperation, { readonly op: "prompt" }>,
  ) => Promise<unknown>;
  readonly remember?: (
    operation: Extract<PermissionApprovalOperation, { readonly op: "remember" }>,
  ) => Promise<unknown>;
  readonly clearLedger?: (
    operation: Extract<PermissionApprovalOperation, { readonly op: "clearLedger" }>,
  ) => unknown;
}

/** Internal host for future mandatory permission policy; no extension service participates. */
export function createPermissionApprovalHost(
  options: PermissionApprovalHostOptions,
): PermissionApprovalHost {
  const effectiveOptions = (): EffectiveProfileOptions => ({
    cwd: options.cwd,
    agentDir: options.agentDir,
    projectTrusted: options.isProjectTrusted(),
  });
  return {
    operate: async (operation: PermissionApprovalOperation): Promise<PermissionApprovalResult> => {
      if (operation.op === "resolve") {
        const selection = resolvePermissionProfile(effectiveOptions());
        if (!selection.ok) throw new Error(selection.message);
        return {
          op: "resolve",
          posture: readPermissionApprovalConfig(effectiveOptions()).posture,
          ruleset: selection.ruleset,
        };
      }
      if (operation.op === "autoApprove")
        return { op: "autoApprove", allowed: options.autoApprove?.(operation) === true };
      if (operation.op === "prompt") {
        const choice = await options.prompt?.(operation);
        return typeof choice === "string" && operation.options.includes(choice)
          ? { op: "prompt", choice }
          : { op: "prompt" };
      }
      if (operation.op === "remember")
        return { op: "remember", written: (await options.remember?.(operation)) === true };
      options.clearLedger?.(operation);
      return { op: "clearLedger" };
    },
  };
}
