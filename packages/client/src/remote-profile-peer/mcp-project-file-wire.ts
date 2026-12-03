import type {
  McpProjectCandidate,
  McpProjectFileView,
} from "../../../runtime/src/mcp/project-file.ts";
import { resultObject } from "./wire.ts";

const STATES = ["pending", "approved", "changed", "rejected"] as const;
const text = (value: unknown, max = 4096): value is string =>
  typeof value === "string" && value.length <= max;
const textList = (value: unknown, max: number): readonly string[] => {
  if (!Array.isArray(value) || value.length > max || !value.every((entry) => text(entry)))
    throw new Error("private runtime returned an invalid project MCP file");
  return value;
};

function candidate(value: unknown): McpProjectCandidate {
  const input = resultObject(value);
  const state = STATES.find((entry) => entry === input["state"]);
  const kind = input["kind"];
  if (
    !text(input["id"], 128) ||
    !text(input["name"], 128) ||
    state === undefined ||
    !text(input["digest"], 128) ||
    (kind !== undefined && kind !== "stdio" && kind !== "remote")
  )
    throw new Error("private runtime returned an invalid project MCP file");
  const optional = (key: string): string | undefined => {
    const entry = input[key];
    if (entry === undefined) return undefined;
    if (!text(entry)) throw new Error("private runtime returned an invalid project MCP file");
    return entry;
  };
  const command = optional("command");
  const resolvedCommand = optional("resolvedCommand");
  const url = optional("url");
  const reason = optional("reason");
  return {
    id: input["id"],
    name: input["name"],
    state,
    ...(kind === undefined ? {} : { kind }),
    ...(command === undefined ? {} : { command }),
    ...(resolvedCommand === undefined ? {} : { resolvedCommand }),
    ...(input["argv"] === undefined ? {} : { argv: textList(input["argv"], 128) }),
    ...(url === undefined ? {} : { url }),
    droppedEnvValues: textList(input["droppedEnvValues"], 64),
    droppedHeaders: textList(input["droppedHeaders"], 64),
    digest: input["digest"],
    ...(reason === undefined ? {} : { reason }),
  };
}

export function mcpProjectFile(value: unknown): McpProjectFileView {
  const input = resultObject(value);
  const mode = input["mode"];
  const candidates = input["candidates"];
  if (
    (mode !== "ask" && mode !== "on" && mode !== "off") ||
    !text(input["file"], 128) ||
    typeof input["present"] !== "boolean" ||
    !Array.isArray(candidates) ||
    candidates.length > 64 ||
    (input["error"] !== undefined && !text(input["error"]))
  )
    throw new Error("private runtime returned an invalid project MCP file");
  return {
    mode,
    file: input["file"],
    present: input["present"],
    ...(input["error"] === undefined ? {} : { error: input["error"] }),
    candidates: candidates.map(candidate),
  };
}
