import { APPROVAL_ACTIONS, CHOICES, requestKey, selectApprovalQueue } from "../approvals/model.ts";
import { defaultCatalog } from "../../actions/defaults.ts";
import { hintKey } from "../../actions/hint-keys.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { maskForApproval, maskPatchForApproval } from "../../redaction.ts";
import { spokenChange } from "../../runtime/approval-details.ts";
import type { ClientState } from "../../state/client-store.ts";
import type { ApprovalEntity, AskEntity } from "../../state/entities.ts";
import { isDialog } from "../ask/model.ts";
import { spokenText } from "./spoken-text.ts";
import { sentences } from "../../text/sentences.ts";

/** One line for the screen reader; `urgent` waits on the person. */
export interface Spoken {
  readonly text: string;
  readonly urgent?: true;
  /** The answer to an approval. */
  readonly answered?: true;
  /** What of an approval's long change is still to be said, on request, while it waits; no pages when all was. */
  readonly more?: { readonly approvalId: string; readonly pages: readonly string[] };
}

/** The button that says the next part of a long change. */
export const HEAR_MORE = "Hear more of the change";

function approvalLines(approval: ApprovalEntity, config: SypiConfig): Spoken {
  const { detail } = approval;
  const chords = new Map(defaultCatalog(config).actions.map((action) => [action.id, action.keys]));
  const keys = CHOICES.filter(
    ([choice]) =>
      (detail !== undefined || choice === "deny") &&
      (choice !== "session" || detail?.session === true) &&
      (choice !== "always" || detail?.everyCall !== true),
  ).map(([choice]) => {
    const chord = hintKey(chords.get(APPROVAL_ACTIONS[choice]) ?? []);
    return `${config.approvals[choice]}: ${chord ?? "Tab to its button"}.`;
  });
  const asked =
    detail === undefined
      ? `${approval.prompt}. ${config.approvals.loading}: until they are read out it can only be denied`
      : `${detail.tool}. ${maskForApproval(detail.arguments, config)}`;
  const critical =
    detail?.critical === undefined ? "" : ` Warning, critical: it ${detail.critical}.`;
  const hidden = detail?.hidden === true ? " Part of it is hidden: show all before allowing." : "";
  const diff = detail?.diff;
  // The patch's first line is `--- path`, which the secret-file rules go by.
  const path = diff?.patch.split("\n", 1)[0]?.replace(/^--- /u, "") ?? "";
  const [first, ...rest] =
    diff === undefined ? [] : spokenChange(diff, maskPatchForApproval(diff.patch, path, config));
  const unshown = detail?.unshown === undefined ? "" : ` ${detail.unshown}`;
  const change = first === undefined ? unshown : `${unshown}\n${first}\n`;
  const further =
    rest.length === 0 ? "" : ` Before you answer, Tab to ${HEAR_MORE} for the rest of it.`;
  return {
    text: `Approval needed: ${asked}.${critical}${hidden}${change}${further} ${keys.join(" ")}`,
    urgent: true,
    more: { approvalId: approval.id, pages: rest },
  };
}

/** The card holds the focus on its choices, where the number keys and the arrows act. */
function howToAnswer(ask: AskEntity): string {
  if (ask.mode === "text") return "Type an answer, then Enter.";
  // Only the first nine have a number.
  const last = Math.min(9, ask.options.length);
  const numbers = last > 1 ? `a number from 1 to ${last}` : "1";
  const pick = ask.mode === "multiple" ? "to tick or untick a choice" : "to choose";
  const field = isDialog(ask) ? "" : " In the answer field, press Escape first.";
  return `Press ${numbers} ${pick}, or use the arrow keys, then Enter to send.${field}`;
}

function askLine(ask: AskEntity): Spoken {
  const options = ask.options.map((option, at) => `${at + 1}. ${option.label}.`).join(" ");
  return { text: `Question: ${ask.question} ${options} ${howToAnswer(ask)}`, urgent: true };
}

/**
 * Turns changes of the open session into lines, each said once: replies a sentence at a time, tool
 * calls, system notices, approvals and questions with how to answer, and how a run ended. What was
 * already there when a session is first seen is history and is not read out.
 */
export function createNarrator(config: () => SypiConfig): (state: ClientState) => Spoken[] {
  /** Characters of each text block already said. */
  const read = new Map<string, number>();
  /** The last thing said about a tool call, run, approval, question or failure. */
  const told = new Map<string, string>();
  /** What each approval and question asked for when it was said; other details are said again. */
  const asked = new Map<string, string>();
  const seen = new Set<string>();
  return (state) => {
    const sessionId = state.activeSessionId;
    if (sessionId === undefined) return [];
    const { sessions, messages, blocks, toolCalls, runs, asks, approvals } = state.entities;
    const session = sessions[sessionId];
    const said: Spoken[] = [];
    const past = !seen.has(sessionId);
    seen.add(sessionId);
    const history = new Set(session?.historyIds);
    const lastRun = session?.runIds.at(-1);
    const run = lastRun === undefined ? undefined : runs[lastRun];
    const { current } = selectApprovalQueue(state);
    const running = run?.status === "running" && current === undefined;
    const once = (key: string, value: string, line: Spoken): void => {
      if (told.get(key) === value) return;
      told.set(key, value);
      if (!past) said.push(line);
    };

    const ids = session?.messageIds ?? [];
    for (const [at, id] of ids.entries()) {
      const message = messages[id];
      if (message === undefined || message.role === "user") continue;
      const old = past || history.has(id);
      // More may still arrive for the newest message of a run that is running and waits on nothing.
      const open = running && at === ids.length - 1 && message.toolCallIds.length === 0;
      for (const blockId of message.blockIds) {
        const block = blocks[blockId];
        if (block === undefined || block.kind !== "text") continue;
        const from = read.get(blockId) ?? 0;
        const rest = block.text.slice(from);
        const end = old || !open ? rest.length : sentences(rest);
        if (end === 0) continue;
        read.set(blockId, from + end);
        const text = old ? "" : spokenText(block.text.slice(0, from + end), from);
        if (!old && text !== "") said.push({ text });
      }
      for (const callId of message.toolCallIds) {
        const call = toolCalls[callId];
        if (call === undefined) continue;
        const how = call.status === "done" ? "finished" : call.status;
        const text = call.status === "running" ? `Running ${call.name}.` : `${call.name} ${how}.`;
        if (old) told.set(callId, call.status);
        else once(callId, call.status, { text });
      }
      if (message.failure !== undefined && !old)
        once(`failure:${id}`, "failed", {
          text: `The run failed: ${message.failure.reason ?? "no reason given"}`,
          urgent: true,
        });
    }

    // Waiting on the person is said even in a session seen for the first time.
    const waiting = [
      ...(current === undefined
        ? []
        : [[current.id, requestKey(current), () => approvalLines(current, config())] as const]),
      ...Object.values(asks)
        .filter((ask) => ask.sessionId === sessionId && ask.status === "pending")
        .map((ask) => [ask.id, "", () => askLine(ask)] as const),
    ];
    for (const [id, request, line] of waiting) {
      if (asked.get(id) === request) continue;
      asked.set(id, request);
      said.push(line());
    }
    for (const approval of Object.values(approvals)) {
      if (approval.status === "pending" || !asked.has(approval.id)) continue;
      once(approval.id, approval.status, {
        text: approval.status === "approved" ? "Allowed." : "Denied.",
        answered: true,
      });
    }

    if (lastRun !== undefined && run !== undefined) {
      if (run.status === "done") once(lastRun, "done", { text: "Reply finished." });
      else if (run.status === "cancelled") once(lastRun, "cancelled", { text: "Stopped." });
      else told.set(lastRun, run.status);
    }
    return said;
  };
}
