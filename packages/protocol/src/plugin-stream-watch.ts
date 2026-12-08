import { isPluginHostId, isPluginHostScope } from "./plugin-host-guards.ts";
import type { PluginHostId, PluginHostScope } from "./plugin-host-contract.ts";

/** The longest `text` a `stream.watch` hook is given. */
export const MAX_STREAM_WATCH_CHARS = 4096;
const MAX_ANSWER_CHARS = 8192;

/**
 * A piece of the reply the model is streaming right now. Asked while the stream runs, never
 * waited for: the answer may arrive after later pieces. `text` is the newest part of what streamed
 * (at most `MAX_STREAM_WATCH_CHARS`, overlapping the part before it) so a plugin can match
 * incrementally; `offset` is how many characters of that source had streamed when it ended.
 */
export interface PluginStreamWatchInput {
  readonly phase: "stream.watch";
  readonly scope: PluginHostScope;
  readonly requestId: PluginHostId;
  /** `text` is the reply's words; `tool-input` is the arguments of the calls it is making. */
  readonly source: "text" | "tool-input";
  readonly text: string;
  readonly offset: number;
}
export type PluginStreamWatchOutput =
  | { readonly decision: "allow" }
  | {
      readonly decision: "abort";
      /** Why, in the plugin's words: shown as "Stopped by <plugin>: <reason>". */
      readonly reason: string;
      /** What the model is told on the retry. */
      readonly instruction: string;
    };

const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
  Reflect.ownKeys(value).every((key) => typeof key === "string");
const same = (value: Record<string, unknown>, expected: readonly string[]) =>
  Reflect.ownKeys(value).length === expected.length && expected.every((key) => key in value);
const words = (value: unknown, max: number, nonempty: boolean): value is string =>
  typeof value === "string" &&
  value.length <= max &&
  !value.includes("\0") &&
  !/\p{Cs}/u.test(value) &&
  (!nonempty || value.length > 0);

export function isPluginStreamWatchInput(value: unknown): value is PluginStreamWatchInput {
  return (
    plain(value) &&
    same(value, ["phase", "scope", "requestId", "source", "text", "offset"]) &&
    value["phase"] === "stream.watch" &&
    isPluginHostScope(value["scope"]) &&
    isPluginHostId(value["requestId"]) &&
    (value["source"] === "text" || value["source"] === "tool-input") &&
    words(value["text"], MAX_STREAM_WATCH_CHARS, false) &&
    typeof value["offset"] === "number" &&
    Number.isSafeInteger(value["offset"]) &&
    value["offset"] >= 0
  );
}

export function isPluginStreamWatchOutput(value: unknown): value is PluginStreamWatchOutput {
  return (
    plain(value) &&
    ((value["decision"] === "allow" && same(value, ["decision"])) ||
      (value["decision"] === "abort" &&
        same(value, ["decision", "reason", "instruction"]) &&
        words(value["reason"], MAX_ANSWER_CHARS, true) &&
        words(value["instruction"], MAX_ANSWER_CHARS, true)))
  );
}
