import { COMMAND_NAME } from "../../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { commandActionId } from "../plugin-views/commands.ts";
import type { ToastButton, ToastRequest, ToastTone } from "./hub.ts";

const TONES: readonly ToastTone[] = ["info", "success", "warning", "danger"];

/** Most buttons a toast takes from a package; the rest are dropped. */
const MAX_BUTTONS = 3;

function buttonsOf(value: unknown): readonly ToastButton[] {
  if (!Array.isArray(value)) return [];
  const out: ToastButton[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const { label, actionId, argument } = item as Record<string, unknown>;
    if (typeof label !== "string" || label === "" || typeof actionId !== "string") continue;
    if (actionId === "") continue;
    out.push({ label, actionId, ...(typeof argument === "string" ? { argument } : {}) });
    if (out.length === MAX_BUTTONS) break;
  }
  return out;
}

/**
 * `toast.show`'s argument: plain text, or a JSON object `{ "text", "tone", "title", "actionId",
 * "argument", "durationMs", "buttons": [{ "label", "actionId", "argument" }], "from" }` for the
 * full request (a package button or a key can send either). `from` names the package and marks the
 * toast as a package's.
 */
export function parseToast(argument: string): ToastRequest | undefined {
  const request = readToast(argument);
  if (request?.from === undefined) return request;
  // A package's toast may only ask for the package's own commands; other actions are stripped.
  const { from } = request;
  const { actionId, argument: arg, buttons, ...rest } = request;
  const own = buttons?.filter((button) => ownCommand(from, button.actionId));
  return {
    ...rest,
    ...(actionId !== undefined && ownCommand(from, actionId)
      ? { actionId, ...(arg === undefined ? {} : { argument: arg }) }
      : {}),
    ...(own === undefined || own.length === 0 ? {} : { buttons: own }),
  };
}

function readToast(argument: string): ToastRequest | undefined {
  const text = argument.trim();
  if (!text.startsWith("{")) return text === "" ? undefined : { text };
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Record<string, unknown>;
    const field = (key: string): string | undefined => {
      const item = record[key];
      return typeof item === "string" ? item : undefined;
    };
    const body = field("text");
    if (body === undefined || body === "") return undefined;
    const tone = TONES.find((candidate) => candidate === field("tone"));
    const title = field("title");
    const actionId = field("actionId");
    const argumentText = field("argument");
    const from = field("from");
    const buttons = buttonsOf(record["buttons"]);
    const ms = record["durationMs"];
    return {
      text: body,
      ...(tone === undefined ? {} : { tone }),
      ...(title === undefined ? {} : { title }),
      ...(actionId === undefined ? {} : { actionId }),
      ...(argumentText === undefined ? {} : { argument: argumentText }),
      ...(typeof ms === "number" && ms >= 0 ? { durationMs: ms } : {}),
      ...(buttons.length === 0 ? {} : { buttons }),
      ...(from === undefined || from === "" ? {} : { from, source: "plugin" as const }),
    };
  } catch {
    return undefined;
  }
}

/** `toast.show`'s argument with the package that asked for the toast named in it. */
export function withOrigin(argument: string, from: string): string {
  const text = argument.trim();
  if (!text.startsWith("{")) return JSON.stringify({ text, from });
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? JSON.stringify({ ...value, from })
      : argument;
  } catch {
    return argument;
  }
}

/** Is the action one of the package's own commands (a dotted name would be another package's)? */
function ownCommand(from: string, actionId: string): boolean {
  const prefix = commandActionId(from, "");
  return actionId.startsWith(prefix) && COMMAND_NAME.test(actionId.slice(prefix.length));
}
