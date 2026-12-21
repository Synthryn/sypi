import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import { adapterFor, resolveAdapter, type AdapterSpec } from "./adapters.ts";
import type { Configuration } from "./config.ts";
import {
  context,
  outputText,
  place,
  result,
  shortPath,
  visibleFrames,
  whereIs,
  type Result,
} from "./results.ts";
import { DebugError, type DebugSession, type Frame, type Variable } from "./session.ts";

type Args = { readonly [key: string]: PluginHostJson };
export interface Call {
  readonly session: DebugSession;
  readonly config: Configuration;
  readonly workspace: string;
  readonly remainingMs: number;
}

const ALLOWED: Record<string, readonly string[]> = {
  "debug.launch": [
    "adapter",
    "mode",
    "program",
    "args",
    "cwd",
    "env",
    "stopOnEntry",
    "host",
    "port",
    "pid",
    "timeoutSeconds",
  ],
  "debug.breakpoints": [
    "action",
    "file",
    "line",
    "function",
    "condition",
    "hitCondition",
    "logMessage",
    "mode",
    "name",
    "variablesReference",
    "frameId",
    "access",
  ],
  "debug.continue": ["timeoutSeconds"],
  "debug.step": ["kind", "timeoutSeconds"],
  "debug.pause": ["timeoutSeconds"],
  "debug.stack": ["levels"],
  "debug.variables": ["frameId", "scope", "variablesReference", "depth"],
  "debug.evaluate": ["expression", "frameId"],
  "debug.threads": [],
  "debug.output": ["maxChars"],
  "debug.stop": [],
  "debug.attach": ["adapter", "host", "port", "pid", "timeoutSeconds"],
  "debug.terminate": [],
};

function integer(args: Args, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new DebugError(`${key} must be a whole number from ${min} to ${max}`);
  return value;
}
function string(args: Args, key: string, max = 2000): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "" || value.length > max || value.includes("\0"))
    throw new DebugError(`${key} must be a text of 1 to ${max} characters`);
  return value;
}
const absolute = (workspace: string, path: string) =>
  isAbsolute(path) ? path : resolve(workspace, path);

/** The wait for a call that lets the program run: its own limit, the ceiling, what is left of the call. */
function waitMs(args: Args, call: Call): number {
  const asked = integer(args, "timeoutSeconds", 1, 60) ?? call.config.timeoutSeconds;
  const available = Math.max(1, Math.floor(call.remainingMs / 1000) - 3);
  return Math.min(asked, call.config.maxTimeoutSeconds, available) * 1000;
}

/** The stack as table rows, the frame to show the source of, and how many internals were left out. */
function frameTable(frames: readonly Frame[], call: Call) {
  const { shown, hidden } = visibleFrames(frames, call.config.hideInternalFrames);
  return {
    top: shown[0],
    hidden,
    rows: shown
      .slice(0, call.config.maxRows)
      .map((frame, index) => [
        String(index),
        frame.name,
        place(call.workspace, frame),
        String(frame.id),
      ]),
  };
}
const HIDDEN = (count: number) => (count === 0 ? "" : ` (${count} Node.js internal frames hidden)`);

/** Where the program is: a stack excerpt, the source around the stop and the output since last time. */
export async function report(call: Call, lead: string): Promise<Result> {
  const { session, config, workspace } = call;
  let table: ReturnType<typeof frameTable> | undefined;
  let unavailable = "";
  if (session.state === "stopped") {
    const { frames } = await session.stack(Math.min(config.maxRows, 20)).catch((error: unknown) => {
      unavailable = `The stack could not be read: ${error instanceof Error ? error.message : String(error)}`;
      return { frames: [] };
    });
    table = frameTable(frames, call);
  }
  const text = table?.top ? context(table.top.file, table.top.line, config.contextLines) : "";
  const printed = outputText(session, config);
  return result(session, true, `${lead} ${whereIs(session, table?.top, workspace)}`.trim(), {
    text: [unavailable, text, printed].filter(Boolean).join("\n\n"),
    columns: table && table.rows.length > 0 ? ["#", "frame", "location", "frameId"] : [],
    rows: table?.rows ?? [],
  });
}

async function attach(
  args: Args,
  call: Call,
  spec: AdapterSpec,
  pid: number | undefined,
  timeout: number,
): Promise<Result> {
  const { session, workspace } = call;
  let request: object;
  let label: string;
  if (pid !== undefined) {
    if (spec.attachPid === undefined)
      return result(
        session,
        false,
        `${spec.label} cannot attach to a process id; use lldb-dap, gdb or dlv.`,
      );
    request = spec.attachPid(pid);
    label = `process ${pid}`;
  } else {
    const port = integer(args, "port", 1, 65535);
    if (port === undefined) throw new DebugError("port or pid is required to attach");
    if (spec.attach === undefined)
      return result(
        session,
        false,
        `${spec.label} cannot attach to a port; launch the program instead.`,
      );
    const host = string(args, "host", 255) ?? "127.0.0.1";
    request = spec.attach({ host, port });
    label = `${host}:${port}`;
  }
  await session.begin(spec, "attach", request, workspace, label);
  await session.settled(timeout);
  return report(call, `Attached to ${label} with ${spec.label}.`);
}

async function launch(args: Args, call: Call): Promise<Result> {
  const { session, config, workspace } = call;
  const mode = args["mode"] ?? "launch";
  if (mode !== "launch" && mode !== "attach")
    throw new DebugError('mode must be "launch" or "attach"');
  const program = string(args, "program");
  const pid = integer(args, "pid", 1, 2_147_483_647);
  const id =
    string(args, "adapter", 64) ??
    (program !== undefined ? adapterFor(program) : pid === undefined ? "node" : "lldb-dap");
  const spec = resolveAdapter(id, config, undefined, undefined, workspace);
  if ("problem" in spec) return result(session, false, spec.problem);
  const timeout = waitMs(args, call);
  if (mode === "attach") return attach(args, call, spec, pid, timeout);
  if (program === undefined) throw new DebugError("program is required to launch");
  const file = absolute(workspace, program);
  if (!existsSync(file) || !statSync(file).isFile())
    throw new DebugError(`${program} is not a file`);
  const cwd = absolute(workspace, string(args, "cwd", 1024) ?? ".");
  const list = args["args"];
  if (
    list !== undefined &&
    (!Array.isArray(list) ||
      list.length > 64 ||
      list.some((item) => typeof item !== "string" || item.length > 2000))
  )
    throw new DebugError("args must be a list of up to 64 texts");
  const env = args["env"];
  if (
    env !== undefined &&
    (!Array.isArray(env) ||
      env.length > 32 ||
      env.some((item) => typeof item !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*=/u.test(item)))
  )
    throw new DebugError("env must be a list of up to 32 NAME=value texts");
  if (args["stopOnEntry"] !== undefined && typeof args["stopOnEntry"] !== "boolean")
    throw new DebugError("stopOnEntry must be true or false");
  const request = {
    program: file,
    args: (list ?? []) as string[],
    cwd,
    env: Object.fromEntries(
      ((env ?? []) as string[]).map((item) => [
        item.slice(0, item.indexOf("=")),
        item.slice(item.indexOf("=") + 1),
      ]),
    ),
    stopOnEntry: args["stopOnEntry"] === true,
  };
  await session.begin(
    spec,
    "launch",
    spec.launch(request),
    cwd,
    shortPath(workspace, file),
    spec.argv?.(request),
  );
  await session.settled(timeout);
  return report(call, `Launched ${shortPath(workspace, file)} with ${spec.label}.`);
}

const ACCESS = ["read", "write", "readWrite"] as const;

/** Makes a watchpoint on `name` (a variable of `variablesReference`, else an expression in a frame). */
async function watch(args: Args, session: DebugSession): Promise<string> {
  const name = string(args, "name", 500);
  if (name === undefined) throw new DebugError("watch needs name");
  const access = args["access"] ?? "write";
  if (!ACCESS.includes(access as (typeof ACCESS)[number]))
    throw new DebugError(`access must be one of: ${ACCESS.join(", ")}`);
  const info = await session.dataInfo(
    name,
    integer(args, "variablesReference", 1, 2_000_000_000),
    integer(args, "frameId", 0, 2_000_000_000),
  );
  if (info.dataId === undefined)
    throw new DebugError(`${name} cannot be watched: ${info.description}`);
  if (info.access.length > 0 && !info.access.includes(access as string))
    throw new DebugError(`${name} can be watched for: ${info.access.join(", ")}`);
  const condition = string(args, "condition", 500);
  const hitCondition = string(args, "hitCondition", 100);
  await session.setData([
    ...session.data.filter((entry) => entry.name !== name),
    {
      name,
      dataId: info.dataId,
      access: access as (typeof ACCESS)[number],
      description: info.description,
      verified: false,
      ...(condition === undefined ? {} : { condition }),
      ...(hitCondition === undefined ? {} : { hitCondition }),
    },
  ]);
  return `Watching ${info.description}.`;
}

const conditions = (entry: { condition?: string; hitCondition?: string; logMessage?: string }) =>
  [
    entry.condition === undefined ? "" : `if ${entry.condition}`,
    entry.hitCondition === undefined ? "" : `hit ${entry.hitCondition}`,
    entry.logMessage === undefined ? "" : `log ${entry.logMessage}`,
  ]
    .filter(Boolean)
    .join(", ");

async function breakpoints(args: Args, call: Call): Promise<Result> {
  const { session, config, workspace } = call;
  const action = args["action"];
  const file = string(args, "file", 1024);
  const line = integer(args, "line", 1, 10_000_000);
  const fn = string(args, "function", 500);
  const list = session.breakpoints;
  const touched = new Set<string>();
  let functionsTouched = false;
  let lead = "Breakpoints:";
  if (action === "set") {
    const condition = string(args, "condition", 500);
    const hitCondition = string(args, "hitCondition", 100);
    const logMessage = string(args, "logMessage", 500);
    if (fn !== undefined) {
      const at = session.functions.findIndex((entry) => entry.name === fn);
      if (at >= 0) session.functions.splice(at, 1);
      session.functions.push({
        name: fn,
        verified: false,
        ...(condition === undefined ? {} : { condition }),
        ...(hitCondition === undefined ? {} : { hitCondition }),
      });
      functionsTouched = true;
      lead = `Set function ${fn}.`;
    } else {
      if (file === undefined || line === undefined)
        throw new DebugError("set needs file and line, or function");
      const path = absolute(workspace, file);
      const at = list.findIndex((entry) => entry.file === path && entry.line === line);
      if (at >= 0) list.splice(at, 1);
      list.push({
        file: path,
        line,
        verified: false,
        ...(condition === undefined ? {} : { condition }),
        ...(hitCondition === undefined ? {} : { hitCondition }),
        ...(logMessage === undefined ? {} : { logMessage }),
      });
      touched.add(path);
      lead = `Set ${shortPath(workspace, path)}:${line}.`;
    }
  } else if (action === "clear") {
    const path = file === undefined ? undefined : absolute(workspace, file);
    let removed = 0;
    if (fn !== undefined || (path === undefined && line === undefined)) {
      for (let index = session.functions.length - 1; index >= 0; index--)
        if (fn === undefined || session.functions[index]?.name === fn) {
          session.functions.splice(index, 1);
          functionsTouched = true;
          removed++;
        }
    }
    for (let index = fn === undefined ? list.length - 1 : -1; index >= 0; index--) {
      const entry = list[index];
      if (!entry || (path !== undefined && entry.file !== path)) continue;
      if (line !== undefined && entry.line !== line && entry.actual !== line) continue;
      touched.add(entry.file);
      list.splice(index, 1);
      removed++;
    }
    lead = `Cleared ${removed} breakpoint${removed === 1 ? "" : "s"}.`;
  } else if (action === "exceptions") {
    const mode = args["mode"];
    if (mode !== "none" && mode !== "uncaught" && mode !== "all")
      throw new DebugError('mode must be "none", "uncaught" or "all"');
    session.exceptions = mode;
    await session.syncExceptions();
    lead = `Pause on exceptions: ${mode}.`;
  } else if (action === "watchInfo") {
    const name = string(args, "name", 500);
    if (name === undefined) throw new DebugError("watchInfo needs name");
    const info = await session.dataInfo(
      name,
      integer(args, "variablesReference", 1, 2_000_000_000),
      integer(args, "frameId", 0, 2_000_000_000),
    );
    lead =
      info.dataId === undefined
        ? `${name} cannot be watched: ${info.description}.`
        : `${info.description}; access: ${info.access.join(", ") || "not stated"}.`;
  } else if (action === "watch") lead = await watch(args, session);
  else if (action === "unwatch") {
    const name = string(args, "name", 500);
    const rest = session.data.filter((entry) => name !== undefined && entry.name !== name);
    const removed = session.data.length - rest.length;
    if (removed > 0) await session.setData(rest);
    lead = `Removed ${removed} watchpoint${removed === 1 ? "" : "s"}.`;
  } else if (action !== "list")
    throw new DebugError(
      'action must be "set", "clear", "list", "exceptions", "watch", "unwatch" or "watchInfo"',
    );
  for (const path of touched) await session.sync(path);
  if (functionsTouched) await session.syncFunctions();
  const status = (entry: { verified: boolean; message?: string | undefined }) =>
    entry.message ?? (entry.verified ? "set" : session.live ? "pending" : "waiting for launch");
  const all = [
    ...list.map((entry) => [
      shortPath(workspace, entry.file),
      String(entry.actual ?? entry.line),
      conditions(entry),
      status(entry),
    ]),
    ...session.functions.map((entry) => [
      `function ${entry.name}`,
      "",
      conditions(entry),
      status(entry),
    ]),
    ...session.data.map((entry) => [
      `watch ${entry.name}`,
      entry.access,
      conditions(entry),
      status(entry),
    ]),
  ];
  const rows = all.slice(0, config.maxRows);
  return result(
    session,
    true,
    `${lead} ${all.length} in all; pause on exceptions: ${session.exceptions}.`,
    {
      columns: ["file", "line", "condition", "status"],
      rows,
      truncated: all.length > rows.length,
    },
  );
}

async function variables(args: Args, call: Call): Promise<Result> {
  const { session, config } = call;
  const depth = integer(args, "depth", 0, 3) ?? 0;
  const wanted = string(args, "scope", 100)?.toLowerCase();
  const ref = integer(args, "variablesReference", 1, 2_000_000_000);
  const budget = config.maxRows;
  const rows: string[][] = [];
  let cut = false;
  const add = (variable: Variable, indent: number) => {
    if (rows.length >= budget) return (cut = true);
    rows.push([
      `${"  ".repeat(indent)}${variable.name}`,
      variable.value,
      variable.type,
      variable.ref > 0 ? String(variable.ref) : "",
    ]);
    return false;
  };
  const expand = async (parent: number, levels: number, indent: number, limit: number) => {
    const { rows: kids, more } = await session.children(parent, limit);
    for (const kid of kids) {
      if (add(kid, indent)) return;
      if (levels > 0 && kid.ref > 0)
        await expand(kid.ref, levels - 1, indent + 1, config.maxChildren);
    }
    if (more) cut = true;
  };
  if (ref !== undefined) await expand(ref, depth, 0, budget);
  else {
    const frameId =
      integer(args, "frameId", 0, 2_000_000_000) ?? (await session.stack(1)).frames[0]?.id;
    if (frameId === undefined) throw new DebugError("There is no stack frame to read");
    for (const scope of await session.scopes(frameId)) {
      if (wanted === undefined ? scope.expensive : !scope.name.toLowerCase().includes(wanted))
        continue;
      if (rows.length >= budget) {
        cut = true;
        break;
      }
      rows.push([scope.name, "", "scope", ""]);
      await expand(scope.ref, depth, 1, budget);
    }
  }
  return result(
    session,
    true,
    `${rows.length} variable rows${cut ? " (more exist: ask for a scope, a variablesReference or less depth)" : ""}.`,
    {
      columns: ["name", "value", "type", "variablesReference"],
      rows,
      truncated: cut,
    },
  );
}

async function evaluate(args: Args, call: Call): Promise<Result> {
  const expression = string(args, "expression", 4000);
  if (expression === undefined) throw new DebugError("expression is required");
  const frameId =
    integer(args, "frameId", 0, 2_000_000_000) ?? (await call.session.stack(1)).frames[0]?.id;
  const done = await call.session.evaluate(expression, frameId);
  const printed = outputText(call.session, call.config);
  return result(call.session, true, `${expression} = ${done.value}`, {
    text: [
      `${done.value}${done.type === "" ? "" : `  (${done.type})`}${done.ref > 0 ? `  [expand with variablesReference ${done.ref}]` : ""}`,
      printed,
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
}

const STEPS = { over: "next", in: "stepIn", out: "stepOut" } as const;

/** Runs one tool call; a `DebugError` is an ordinary, explained result. */
export async function runTool(tool: string, input: PluginHostJson, call: Call): Promise<Result> {
  const allowed = ALLOWED[tool];
  if (
    !allowed ||
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !allowed.includes(key))
  )
    throw new DebugError("Invalid input");
  const args = input as Args;
  const { session } = call;
  switch (tool) {
    case "debug.launch":
      return launch(args, call);
    case "debug.attach":
      return launch({ ...args, mode: "attach" }, call);
    case "debug.terminate": {
      const was = await session.end(true);
      return result(
        session,
        true,
        was
          ? "Terminated the program and ended the debugging session."
          : "Nothing was being debugged.",
        { text: outputText(session, call.config) },
      );
    }
    case "debug.breakpoints":
      return breakpoints(args, call);
    case "debug.continue":
      await session.resume("continue", waitMs(args, call));
      return report(call, "Continued.");
    case "debug.step": {
      const kind = args["kind"];
      if (kind !== "over" && kind !== "in" && kind !== "out")
        throw new DebugError('kind must be "over", "in" or "out"');
      await session.resume(STEPS[kind], waitMs(args, call));
      return report(call, `Stepped ${kind}.`);
    }
    case "debug.pause":
      await session.pause(waitMs(args, call));
      return report(call, "Paused.");
    case "debug.stack": {
      const { frames, total } = await session.stack(
        integer(args, "levels", 1, 100) ?? call.config.maxRows,
      );
      const { top, rows, hidden } = frameTable(frames, call);
      return result(
        session,
        true,
        `${total} frame${total === 1 ? "" : "s"}${HIDDEN(hidden)}${total > frames.length ? `, first ${frames.length} read` : ""}. ${whereIs(session, top, call.workspace)}`,
        {
          text: top ? context(top.file, top.line, call.config.contextLines) : "",
          columns: ["#", "frame", "location", "frameId"],
          rows,
          truncated: total > frames.length,
        },
      );
    }
    case "debug.threads": {
      const threads = await session.threads();
      const here = session.stop?.threadId;
      return result(session, true, `${threads.length} thread${threads.length === 1 ? "" : "s"}.`, {
        columns: ["id", "name", "note"],
        rows: threads
          .slice(0, call.config.maxRows)
          .map((thread) => [
            String(thread.id),
            thread.name,
            thread.id === here ? "stopped here" : "",
          ]),
        truncated: threads.length > call.config.maxRows,
      });
    }
    case "debug.output": {
      const page = session.pageOutput(
        integer(args, "maxChars", 1, 8000) ?? call.config.maxOutputBytes,
      );
      return result(
        session,
        true,
        page.text === ""
          ? "No buffered output."
          : `${page.text.length} characters${page.left > 0 ? `; ${page.left} more are buffered, call again` : ""}.`,
        {
          text: `${page.cut > 0 ? `[${page.cut} characters dropped before this]\n` : ""}${page.text.replace(/\n$/u, "")}`,
        },
      );
    }
    case "debug.variables":
      return variables(args, call);
    case "debug.evaluate":
      return evaluate(args, call);
    default: {
      const was = await session.end();
      return result(
        session,
        true,
        was ? "Stopped the debugging session and the program." : "Nothing was being debugged.",
        {
          text: outputText(session, call.config),
        },
      );
    }
  }
}
