import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { ConversationRecord } from "../storage/conversation.ts";
import { completed, toolCalls } from "./prune.ts";
import type { RuleFiles } from "./rule-files.ts";

const FILE_TOOLS: ReadonlySet<string> = new Set(["read", "edit", "write"]);
/** The most recently used folders whose rules a request looks for. */
const MAX_FOLDERS = 64;

/** The workspace-relative folders below `root` whose files the conversation read or changed, by path. */
export function foldersUsed(root: string, records: readonly ConversationRecord[]): string[] {
  const done = records.flatMap(({ kind, effectId, content }) =>
    kind === "tool-result" && effectId !== undefined && completed(content) ? [effectId] : [],
  );
  if (done.length === 0) return [];
  const calls = toolCalls(records, new Set(done));
  const folders = new Set<string>();
  for (const id of done.toReversed()) {
    const call = calls.get(id);
    const path = call?.args["path"];
    if (call === undefined || !FILE_TOOLS.has(call.name) || typeof path !== "string") continue;
    const folder = relative(root, dirname(resolve(root, path.replace(/\?.*$/su, ""))));
    if (folder === "" || isAbsolute(folder) || folder.split(sep)[0] === "..") continue;
    folders.add(folder);
    if (folders.size === MAX_FOLDERS) break;
  }
  return [...folders].toSorted();
}

/**
 * Rule files of the subfolders a run has worked in. They are known only once a file there was used,
 * so they ride at the end of the request: the system prompt and the sent history stay byte-stable.
 */
export async function folderRulesNote(
  rules: { readonly root: string; below(folders: readonly string[]): Promise<RuleFiles> },
  records: readonly ConversationRecord[],
): Promise<string | undefined> {
  const folders = foldersUsed(rules.root, records);
  if (folders.length === 0) return undefined;
  return (await rules.below(folders)).text || undefined;
}
