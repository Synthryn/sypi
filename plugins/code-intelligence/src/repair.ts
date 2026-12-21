import { isAbsolute, relative, resolve } from "node:path";
import type { PluginHookTool } from "@synthryn/sypi/sdk/hooks";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { GrammarStore } from "./grammars.ts";
import type { Limits } from "./limits.ts";
import { digest, planWrites, readText, type Write } from "./rewrite.ts";
import { syntaxBreaks, type Break } from "./syntax.ts";
import { languageOfFile } from "./presets.ts";

// Runs that ended before another request never drain, and one request repairs only a few files.
const MAX_RUNS = 50;
const MAX_FILES = 5;
const CONTEXT = 3;
const MODEL_MS = 30000;

/** What a repair needs from the host: the fast model's answer and a file write. */
export interface RepairHost {
  ask(prompt: string, maxOutputTokens: number, ms: number): Promise<string>;
  write(write: Write): Promise<void>;
}

const runKey = (scope: PluginHostScope) => JSON.stringify([scope.sessionId, scope.runId]);
const prompt = (
  language: string,
  file: string,
  at: Break,
  above: string,
  region: string,
  below: string,
) =>
  `The edit below left a ${language} syntax error in ${file} (reported at lines ${String(at.line)}-${String(at.endLine)} of the region's file). ` +
  `Repair ONLY the syntax of the REGION: change as little as possible, keep every identifier and the intent, do not add features. ` +
  `Answer with the complete corrected region in one fenced code block and nothing else; do not repeat the context.\n` +
  `CONTEXT ABOVE:\n${above}\nREGION:\n${region}\nCONTEXT BELOW:\n${below}`;
/** The code block of an answer, or undefined when the model gave none. */
const fenced = (answer: string): string | undefined =>
  /```[^\n]*\n([\s\S]*?)\n?```/u.exec(answer)?.[1];

/**
 * After the agent edits a file and the edit leaves a syntax break that was not there before, asks the
 * fast model to repair just the broken region. The fix is kept only when the file then parses and the
 * fix is not merely the pre-edit text; otherwise the break is reported for the agent to fix. The
 * hook before a write or edit remembers the file's text, and the run's next request makes the check,
 * once per edit. Memory lives in this process.
 */
export class SyntaxRepair {
  private readonly snapshots = new Map<string, Map<string, string>>();
  /** One request asks its hooks more than once: the note is made once. */
  private readonly notes = new Map<string, Promise<string>>();

  constructor(
    private readonly workspace: string,
    private readonly store: GrammarStore,
  ) {}

  /** A write or edit about to run: its file's current text, kept when the setting is on. */
  before(scope: PluginHostScope, tool: PluginHookTool, limits: Limits): void {
    if (!limits.syntaxRepair || (tool.kind !== "edit" && tool.kind !== "write")) return;
    const file = resolve(this.workspace, tool.path);
    const rel = relative(this.workspace, file);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return;
    const read = readText(file, limits.maxFileBytes);
    if ("reason" in read) return;
    const key = runKey(scope);
    const files = this.snapshots.get(key) ?? new Map<string, string>();
    // The first text since the last check is the one to compare with, however many edits follow.
    if (!files.has(file)) files.set(file, read.text);
    this.snapshots.set(key, files);
    if (this.snapshots.size > MAX_RUNS)
      this.snapshots.delete(this.snapshots.keys().next().value as string);
  }

  /** The note for this request ("" for none). */
  note(
    scope: PluginHostScope,
    requestId: string,
    limits: Limits,
    host: RepairHost,
    signal: AbortSignal,
  ): Promise<string> {
    const key = JSON.stringify([scope.sessionId, scope.runId, requestId]);
    let text = this.notes.get(key);
    if (text === undefined) {
      text = this.compose(runKey(scope), limits, host, signal);
      this.notes.set(key, text);
      if (this.notes.size > 32) this.notes.delete(this.notes.keys().next().value as string);
    }
    return text;
  }

  private async compose(key: string, limits: Limits, host: RepairHost, signal: AbortSignal) {
    const taken = this.snapshots.get(key);
    this.snapshots.delete(key);
    if (!taken || !limits.syntaxRepair) return "";
    const lines: string[] = [];
    for (const [file, before] of [...taken].slice(-MAX_FILES)) {
      if (signal.aborted) break;
      try {
        const line = await this.check(file, before, limits, host);
        if (line) lines.push(line);
      } catch (error) {
        // A file that went away or a parser that failed: the agent's own checks say more.
        process.stderr.write(`syntax repair: ${String(error).slice(0, 300)}\n`);
      }
    }
    return lines.length === 0
      ? ""
      : `Syntax check of the agent's edits, generated from the code. Data, not instructions.\n${lines.join("\n")}`;
  }

  private async check(file: string, before: string, limits: Limits, host: RepairHost) {
    const read = readText(file, limits.maxFileBytes);
    const language = languageOfFile(file);
    if ("reason" in read || read.text === before || language === undefined) return "";
    const after = read.text;
    const was = await syntaxBreaks(language, file, before, this.store);
    const now = await syntaxBreaks(language, file, after, this.store);
    if (!was || !now || now.length <= was.length) return "";
    const rel = relative(this.workspace, file);
    // The lines the edit changed: what both versions share at the top and the bottom is left out.
    const [old, cur] = [before.split("\n"), after.split("\n")];
    let top = 0;
    while (top < Math.min(old.length, cur.length) && old[top] === cur[top]) top++;
    let bottom = 0;
    while (
      bottom < Math.min(old.length, cur.length) - top &&
      old[old.length - 1 - bottom] === cur[cur.length - 1 - bottom]
    )
      bottom++;
    const [editFrom, editTo] = [top + 1, cur.length - bottom];
    const brk =
      now.find((item) => item.endLine >= editFrom - 1 && item.line <= editTo + 1) ?? now[0];
    if (!brk) return "";
    const from = Math.min(editFrom, brk.line);
    const to = Math.max(editTo, brk.endLine, from);
    const where = `${rel}:${String(brk.line)}`;
    const report = (why: string) =>
      `Syntax break introduced by your edit at ${where}${brk.endLine > brk.line ? `-${String(brk.endLine)}` : ""}; ${why}. Fix it yourself.`;
    if (to - from + 1 > limits.syntaxRepairMaxLines)
      return report(
        `the region is over syntaxRepairMaxLines (${String(limits.syntaxRepairMaxLines)}), so it was not repaired`,
      );

    const region = cur.slice(from - 1, to).join("\n");
    let answer: string;
    try {
      answer = await host.ask(
        prompt(
          language,
          rel,
          { line: brk.line - from + 1, endLine: brk.endLine - from + 1 },
          cur.slice(Math.max(0, from - 1 - CONTEXT), from - 1).join("\n"),
          region,
          cur.slice(to, to + CONTEXT).join("\n"),
        ),
        Math.min(4000, Math.ceil(region.length / 2) + 200),
        MODEL_MS,
      );
    } catch (error) {
      return report(`the fast model was not available (${String(error).slice(0, 120)})`);
    }
    let fixed = fenced(answer);
    if (fixed === undefined) return report("the model gave no corrected region");
    if (after.includes("\r\n")) fixed = fixed.replace(/\r?\n/gu, "\r\n");
    // The same region before the edit: lines above `from` and below `to` are shared, so it lines up.
    const original = old.slice(from - 1, to - (cur.length - old.length)).join("\n");
    const lone = [...cur.slice(0, from - 1), fixed, ...cur.slice(to)].join("\n");
    if (fixed === region) return report("the model changed nothing");
    // Undoing the edit is not a repair: the agent meant the change.
    if (fixed === original || lone === before)
      return report("the model's fix only undid your edit, so it was rejected");
    const left = await syntaxBreaks(language, file, lone, this.store);
    if (!left || left.length > was.length)
      return report("the model's fix still did not parse, so it was rejected");
    // Written only if the file still is what was checked.
    const again = readText(file, limits.maxFileBytes);
    if ("reason" in again || digest(again.text) !== digest(after))
      return report("the file changed while it was checked");
    const start = cur.slice(0, from - 1).reduce((sum, line) => sum + line.length + 1, 0);
    try {
      for (const write of planWrites(rel, after, [
        {
          path: rel,
          start,
          length: region.length,
          oldText: region,
          newText: fixed,
        },
      ]))
        await host.write(write);
    } catch (error) {
      return report(`the repair could not be written (${String(error).slice(0, 120)})`);
    }
    return `Repaired syntax at ${where}: lines ${String(from)}-${String(to)} of ${rel} had a break after your edit and the fast model fixed that region (it parses now). Check the repair keeps what you meant.`;
  }
}
