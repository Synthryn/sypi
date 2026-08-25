import { spawn } from "node:child_process";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";

export type UserHookEvent =
  | "tool_execution_start"
  | "tool_execution_end"
  | "input"
  | "session_start"
  | "session_shutdown"
  | "agent_end"
  | "session_before_compact"
  | "session_compact";

export type UserHookGate = "blocking" | "advisory";

export interface UserHook {
  readonly command: string;
  readonly args: readonly string[];
  readonly gate: UserHookGate;
}

export type UserHooks = Readonly<Record<UserHookEvent, readonly UserHook[]>>;

export interface UserHookFailure {
  readonly event: UserHookEvent;
  readonly hook: UserHook;
  readonly error: Error;
}

export interface UserHookExecution {
  readonly event: UserHookEvent;
  readonly cwd: string;
}

export type UserHookExecutor = (hook: UserHook, execution: UserHookExecution) => Promise<void>;

const USER_HOOK_EVENTS: readonly UserHookEvent[] = [
  "tool_execution_start",
  "tool_execution_end",
  "input",
  "session_start",
  "session_shutdown",
  "agent_end",
  "session_before_compact",
  "session_compact",
];

export function isUserHookEvent(value: string): value is UserHookEvent {
  return (USER_HOOK_EVENTS as readonly string[]).includes(value);
}

const EMPTY_USER_HOOKS: UserHooks = {
  tool_execution_start: [],
  tool_execution_end: [],
  input: [],
  session_start: [],
  session_shutdown: [],
  agent_end: [],
  session_before_compact: [],
  session_compact: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !value.includes("\0");
}

function parseHook(value: unknown): UserHook | undefined {
  if (!isRecord(value) || !validString(value["command"])) return undefined;
  const args = value["args"];
  if (args !== undefined && (!Array.isArray(args) || !args.every(validString))) return undefined;
  const gate = value["gate"];
  if (gate !== undefined && gate !== "blocking" && gate !== "advisory") return undefined;
  return { command: value["command"], args: args ?? [], gate: gate ?? "advisory" };
}

/** Read validated hooks from global profile plus trusted project profile overlay. */
export function readUserHooks(options: EffectiveProfileOptions): UserHooks {
  const configured = readProfileBlock(options, "hooks");
  if (configured === undefined) return EMPTY_USER_HOOKS;
  const result: Record<UserHookEvent, readonly UserHook[]> = { ...EMPTY_USER_HOOKS };
  for (const event of USER_HOOK_EVENTS) {
    const hooks = configured[event];
    if (!Array.isArray(hooks)) continue;
    result[event] = hooks.map(parseHook).filter((hook): hook is UserHook => hook !== undefined);
  }
  return result;
}

function hookError(hook: UserHook, event: UserHookEvent, detail: string): Error {
  return new Error(
    `hook ${JSON.stringify(hook.command)} for ${event} failed: ${detail}; fix or remove profile hooks.${event}`,
  );
}

/** Execute direct commands only in their session workspace. Hooks receive no inherited credential environment. */
export const executeUserHook: UserHookExecutor = async (hook, execution) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(hook.command, [...hook.args], {
      cwd: execution.cwd,
      env: { PATH: process.env["PATH"] ?? "", SYPI_HOOK_EVENT: execution.event },
      stdio: ["ignore", "ignore", "pipe"],
      shell: false,
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString()}`.slice(0, 500);
    });
    child.once("error", (error: Error) => reject(hookError(hook, execution.event, error.message)));
    child.once("close", (code: number | null) => {
      if (code === 0) resolve();
      else reject(hookError(hook, execution.event, stderr.trim() || `exit ${String(code)}`));
    });
  });

export class UserHookDispatcher {
  private readonly getHooks: () => UserHooks;
  private readonly execute: UserHookExecutor;
  private readonly getCwd: () => string;

  constructor(
    getHooks: () => UserHooks,
    execute: UserHookExecutor = executeUserHook,
    getCwd: () => string = () => process.cwd(),
  ) {
    this.getHooks = getHooks;
    this.execute = execute;
    this.getCwd = getCwd;
  }

  async dispatch(
    event: UserHookEvent,
    reportAdvisory: (failure: UserHookFailure) => void,
  ): Promise<void> {
    for (const hook of this.getHooks()[event]) {
      try {
        await this.execute(hook, { event, cwd: this.getCwd() });
      } catch (error) {
        const failure = {
          event,
          hook,
          error: error instanceof Error ? error : new Error(String(error)),
        };
        if (hook.gate === "blocking") throw failure.error;
        reportAdvisory(failure);
      }
    }
  }
}
