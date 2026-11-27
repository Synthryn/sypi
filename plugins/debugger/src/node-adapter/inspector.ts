import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { CallFrame, Evaluated, Properties, RemoteObject } from "./cdp.ts";
import { describe, typeOf } from "./values.ts";

type Args = Record<string, unknown>;
type Send = <T>(method: string, params?: object) => Promise<T>;
const GROUP = "sypi";
const SCOPE_NAMES: Record<string, string> = {
  local: "Local",
  closure: "Closure",
  block: "Block",
  catch: "Catch",
  script: "Script",
  global: "Global",
  module: "Module",
  with: "With",
  eval: "Eval",
};

export class Failure extends Error {}

export const text = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value === "") throw new Failure(`${name} is required`);
  return value;
};

/** What the program shows while it is stopped: frames, scopes, variables, evaluation. */
export class Inspector {
  frames: readonly CallFrame[] = [];
  paused = false;
  readonly scripts = new Map<string, string>();
  private handleSerial = 0;
  private readonly handles = new Map<number, { object: RemoteObject; self?: RemoteObject }>();

  constructor(private readonly send: Send) {}

  /** The program runs again: frames and every variablesReference are gone. */
  resume() {
    this.paused = false;
    this.frames = [];
    this.handles.clear();
  }

  handleFor(object: RemoteObject, self?: RemoteObject): number {
    const id = ++this.handleSerial;
    this.handles.set(id, { object, ...(self ? { self } : {}) });
    return id;
  }

  stackTrace(args: Args) {
    const start = Number(args["startFrame"] ?? 0);
    const levels = Number(args["levels"] ?? 0);
    const end = levels > 0 ? start + levels : this.frames.length;
    return {
      totalFrames: this.frames.length,
      stackFrames: this.frames.slice(start, end).map((frame, offset) => {
        const url = frame.url || (this.scripts.get(frame.location.scriptId) ?? "");
        const file = url.startsWith("file://") ? fileURLToPath(url) : undefined;
        return {
          id: start + offset + 1,
          name: frame.functionName === "" ? "(anonymous)" : frame.functionName,
          line: frame.location.lineNumber + 1,
          column: (frame.location.columnNumber ?? 0) + 1,
          source:
            file === undefined
              ? {
                  name: url === "" ? "(eval)" : url,
                  sourceReference: Number(frame.location.scriptId),
                }
              : { name: basename(file), path: file },
        };
      }),
    };
  }

  private frame(args: Args): CallFrame {
    const frame = this.frames[Number(args["frameId"]) - 1];
    if (!frame) throw new Failure("Unknown frame: the program is not stopped there");
    return frame;
  }

  scopes(args: Args) {
    const frame = this.frame(args);
    return {
      scopes: frame.scopeChain.map((scope) => ({
        name:
          (SCOPE_NAMES[scope.type] ?? scope.type) +
          (scope.name && scope.type !== "local" ? ` (${scope.name})` : ""),
        variablesReference: this.handleFor(
          scope.object,
          scope.type === "local" ? frame.this : undefined,
        ),
        expensive: scope.type === "global",
      })),
    };
  }

  private variable(name: string, value: RemoteObject) {
    return {
      name,
      value: describe(value),
      type: typeOf(value),
      variablesReference: value.objectId ? this.handleFor(value) : 0,
    };
  }

  async variables(args: Args) {
    const held = this.handles.get(Number(args["variablesReference"]));
    if (!held?.object.objectId)
      throw new Failure("Unknown variablesReference: it expired when the program resumed");
    const got = await this.send<Properties>("Runtime.getProperties", {
      objectId: held.object.objectId,
      ownProperties: true,
      generatePreview: true,
    });
    const rows = [
      ...(held.self && held.self.type !== "undefined" ? [this.variable("this", held.self)] : []),
      ...got.result
        .filter((property) => property.name !== "__proto__")
        .map((property) =>
          property.value
            ? this.variable(property.name, property.value)
            : {
                name: property.name,
                value: property.get || property.set ? "(getter)" : "<not initialized>",
                type: "accessor",
                variablesReference: 0,
              },
        ),
      ...(got.internalProperties ?? []).flatMap((property) =>
        property.name === "[[Entries]]" && property.value
          ? [this.variable(property.name, property.value)]
          : [],
      ),
    ];
    const start = Number(args["start"] ?? 0);
    const count = Number(args["count"] ?? 0);
    return { variables: rows.slice(start, count > 0 ? start + count : undefined) };
  }

  async evaluate(args: Args) {
    const expression = text(args["expression"], "expression");
    // While paused the global evaluate would wait for the program to resume, so use the top frame.
    const target = this.paused ? { frameId: args["frameId"] ?? 1 } : {};
    const result = this.paused
      ? await this.send<Evaluated>("Debugger.evaluateOnCallFrame", {
          callFrameId: this.frame(target).callFrameId,
          expression,
          objectGroup: GROUP,
          generatePreview: true,
        })
      : await this.send<Evaluated>("Runtime.evaluate", {
          expression,
          objectGroup: GROUP,
          generatePreview: true,
          replMode: true,
        });
    if (result.exceptionDetails)
      throw new Failure(
        result.exceptionDetails.exception?.description?.split("\n")[0] ??
          result.exceptionDetails.text,
      );
    return {
      result: describe(result.result),
      type: typeOf(result.result),
      variablesReference: result.result.objectId ? this.handleFor(result.result) : 0,
    };
  }
}
