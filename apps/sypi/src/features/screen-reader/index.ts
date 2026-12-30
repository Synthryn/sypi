/**
 * `sypi --screen-reader`: a conversation as plain lines, without the screen. New text is written once,
 * a sentence at a time; every wait names what it is for; approvals and questions are numbered choices.
 */
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { spokenChange, unshownChange } from "../../runtime/approval-details.ts";
import type { RuntimeSession } from "../../runtime/connect-shared.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { sentences } from "../../text/sentences.ts";
import { allows, type HeadlessOptions } from "../../headless/args.ts";
import { headlessReason } from "../../headless/failure-code.ts";
import { decideMcp, mcpPrompts, type McpPrompt } from "../../headless/mcp-consent.ts";
import type { Output } from "../../headless/print.ts";
import { prepareSession } from "../../headless/session.ts";
import { watchRun, type HeadlessEvent } from "../../headless/watch.ts";

type Event =
  | HeadlessEvent
  | { readonly type: "mcp"; readonly consent: McpPrompt }
  | { readonly type: "compact" }
  | { readonly type: "held"; readonly id: string };

/** Reads one typed line; `undefined` once the input has ended. */
type Ask = (question: string) => Promise<string | undefined>;

/** Long enough for what the terminal already holds to reach us. */
const SETTLE_MS = 20;

export interface TypedInput {
  /** The next line in the order typed: a message may be written ahead. */
  message(question: string): Promise<string | undefined>;
  /**
   * The next line typed after `question` was said. A person at a terminal cannot have meant an
   * earlier line as its answer, so those are dropped, and said to be; piped lines are a script.
   */
  answer(question: string): Promise<string | undefined>;
}

export function typedInput(
  lines: AsyncIterator<string>,
  terminal: boolean,
  say: (line: string) => void,
): TypedInput {
  const waiting: string[] = [];
  let ended = false;
  let failure: unknown;
  let wake: (() => void) | undefined;
  // Read as they arrive, so that what was there before a question is known when it is asked.
  void (async () => {
    try {
      for (let next = await lines.next(); next.done !== true; next = await lines.next()) {
        waiting.push(next.value.trim());
        wake?.();
      }
    } catch (error) {
      failure = error;
    }
    ended = true;
    wake?.();
  })();
  const message = async (question: string): Promise<string | undefined> => {
    say(question);
    const none = () => waiting.length === 0 && !ended;
    while (none()) await new Promise<void>((resolve) => (wake = resolve));
    if (failure !== undefined) throw failure;
    return waiting.shift();
  };
  return {
    message,
    async answer(question) {
      if (terminal) {
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
        for (const early of waiting.splice(0))
          say(`Not used as an answer, it was typed before the question: ${showForApproval(early)}`);
      }
      return message(question);
    },
  };
}

/** The numbers typed (`2`, or `1, 3` with `many`), asked again until they name choices. */
async function choose(
  ask: Ask,
  question: string,
  choices: readonly string[],
  many = false,
): Promise<readonly number[] | undefined> {
  const list = choices.map((choice, index) => `${index + 1}. ${choice}`).join("\n");
  const how = many
    ? "Type the numbers, separated by commas, then Enter:"
    : "Type a number, then Enter:";
  for (;;) {
    const typed = await ask(`${question}\n${list}\n${how}`);
    if (typed === undefined) return undefined;
    const picked = typed.split(",").map((part) => Number(part.trim()) - 1);
    if (
      (many || picked.length === 1) &&
      picked.every((index) => Number.isInteger(index) && index >= 0 && index < choices.length)
    )
      return picked;
  }
}

export async function runScreenReader(
  session: RuntimeSession,
  client: ClientStore,
  options: HeadlessOptions,
  input: TypedInput,
  out: Output,
): Promise<number> {
  const { control } = session;
  const say = (line: string) => out.stdout(`${line}\n`);
  const ask: Ask = (question) => input.answer(question);
  const prepared = await prepareSession(session, client, options);
  for (const warning of prepared.warnings) say(`Warning: ${warning}`);
  say("SyPi, screen-reader mode. /quit leaves; Control C stops at once.");

  /** One message and everything it leads to; false once the input has ended. */
  const turn = async (message: string): Promise<boolean> => {
    const events: Event[] = [];
    let wake: (() => void) | undefined;
    const push = (event: Event) => {
      events.push(event);
      wake?.();
    };
    const watch = watchRun(client, push, session.readback);
    const stopMcp = mcpPrompts(control, watch.owns, (consent) => push({ type: "mcp", consent }));
    const stopCompaction = control.onContextChanged?.(() => push({ type: "compact" }));
    const stopHeld = session.queue.view.subscribe(() => {
      const held = session.queue.view
        .get()
        .rows.find((row) => row.held === true && row.sessionId === prepared.sessionId);
      if (held !== undefined) push({ type: "held", id: held.id });
    });
    let text = "";
    const speak = (end = text.length) => {
      const whole = text.slice(0, end).trim();
      text = text.slice(end);
      if (whole !== "") say(whole);
    };
    let compacting = false;
    let open = true;
    /** The person is gone: nothing may be answered for them. */
    const leave = async () => {
      open = false;
      await control.stop();
    };
    try {
      const sent = await control.send(message);
      if (!sent.ok) {
        say(`Not sent: ${headlessReason(sent)}`);
        return true;
      }
      watch.claim(sent.submissionId);
      while (open) {
        const event = events.shift();
        if (event === undefined) {
          await new Promise<void>((resolve) => (wake = resolve));
          continue;
        }
        if (event.type === "text") {
          text += event.text;
          speak(sentences(text));
          continue;
        }
        if (event.type === "thinking" || event.type === "tool_update") continue;
        if (event.type === "compact") {
          if (compacting) continue;
          const view = await control.context?.();
          if (view?.phase !== "awaiting-consent") continue;
          compacting = true;
          const picked = await choose(ask, "The conversation is nearly too long. Compact it?", [
            "Compact",
            "Do not compact",
          ]);
          if (picked === undefined) await leave();
          else await control.decideCompaction?.(picked[0] === 0 ? "once" : "decline");
          compacting = false;
          continue;
        }
        speak();
        if (event.type === "tool_started") say(`Running ${event.name}.`);
        else if (event.type === "tool_finished")
          say(
            event.status === "done"
              ? `${event.name} finished.`
              : `${event.name} ${event.status}: ${event.output.split("\n", 1)[0] ?? ""}`,
          );
        else if (event.type === "approval_request") {
          const { approvalId, tool, critical } = event;
          let allowed = allows(options.allow, tool) && critical === undefined;
          if (!allowed) {
            const warning = critical === undefined ? "" : `\nWarning, critical: it ${critical}.`;
            const pages = event.diff === undefined ? [] : spokenChange(event.diff);
            const unshown = unshownChange(tool, event.diff);
            const needed = `Approval needed for ${tool}: ${event.arguments}${unshown === undefined ? "" : `\n${unshown}`}${warning}`;
            let page = 0;
            let question = pages.length === 0 ? needed : `${needed}\n${pages[0]}`;
            let picked: readonly number[] | undefined;
            for (;;) {
              picked = await choose(ask, question, [
                "Deny",
                "Allow once",
                ...(page + 1 < pages.length ? ["Hear more of the change"] : []),
              ]);
              if (picked?.[0] !== 2) break;
              question = `${pages[++page]}\nApproval needed for ${tool}.`;
            }
            if (picked === undefined) {
              await control.approve(approvalId, "deny");
              await leave();
              continue;
            }
            allowed = picked[0] === 1;
          }
          const answered = await control.approve(approvalId, allowed ? "once" : "deny");
          if (!answered.ok) say(`The answer was not taken: ${answered.reason}`);
        } else if (event.type === "mcp") {
          const { consent } = event;
          const picked = allows(options.allow, consent.tool)
            ? [1]
            : await choose(
                ask,
                `Approval needed for ${showForApproval(consent.tool)} of server ${showForApproval(consent.server)}: ${showForApproval(consent.arguments)}`,
                ["Deny", "Allow once"],
              );
          const decided = await decideMcp(control, consent, picked?.[0] === 1);
          if (!decided.ok) say(`The answer was not taken: ${decided.reason}`);
          if (picked === undefined) await leave();
        } else if (event.type === "ask_request") {
          let answer: { selected: string[]; text: string } | null = null;
          if (event.mode === "text") {
            const typed = await ask(`${event.question}\nType an answer, then Enter:`);
            if (typed !== undefined) answer = { selected: [], text: typed };
          } else {
            const picked = await choose(
              ask,
              event.question,
              event.options,
              event.mode === "multiple",
            );
            if (picked !== undefined)
              answer = { selected: picked.map((index) => event.options[index] ?? ""), text: "" };
          }
          const answered = await control.answerAsk?.(event.askId, answer);
          if (answered?.ok === false) say(`The answer was not taken: ${answered.reason}`);
          if (answer === null) await leave();
        } else if (event.type === "held") {
          await session.queue.remove(event.id);
          say("The session's queue is paused, so the message was not run.");
          open = false;
        } else {
          say(event.ok ? "Reply finished." : `The run failed: ${event.error ?? "no reason given"}`);
          return true;
        }
      }
      speak();
      return true;
    } finally {
      watch.stop();
      stopMcp();
      stopCompaction?.();
      stopHeld();
    }
  };

  let message = options.prompt.trim();
  for (;;) {
    if (message === "") {
      const typed = await input.message("Your message:");
      if (typed === undefined) break;
      message = typed;
    }
    if (message === "/quit" || message === "/exit") break;
    if (message.startsWith("/")) say("Commands are not available in screen-reader mode.");
    else if (message !== "") await turn(message);
    message = "";
  }
  return 0;
}
