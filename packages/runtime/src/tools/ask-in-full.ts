import { MAX_ACTIVITY_TEXT } from "../../../protocol/src/event-contract.ts";
import type {
  PluginHostDialogAsk,
  PluginHostDialogValue,
} from "../../../protocol/src/plugin-host-contract.ts";

/** Room for the line that says which part a card is. */
const PART_LINE = 32;

/** `text` in pieces of at most `room` characters: cut after a line or a list's comma where there is one. */
function parts(text: string, room: number): string[] {
  const found: string[] = [];
  let rest = text;
  while (rest.length > room) {
    const line = rest.lastIndexOf("\n", room - 1);
    const comma = rest.lastIndexOf(", ", room - 1);
    // Never through a character that takes two units.
    const whole = (rest.codePointAt(room - 1) ?? 0) > 0xffff ? room - 1 : room;
    const end = line > 0 ? line + 1 : comma > 0 ? comma + 1 : whole;
    found.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return [...found, rest];
}

/**
 * Puts a question to the person with all of its text. A client drops a question longer than
 * {@link MAX_ACTIVITY_TEXT}, so a longer one goes over several cards: each but the last only offers
 * to go on, and the last one asks. Refusing any of them refuses the whole.
 */
export async function askInFull(
  spec: PluginHostDialogAsk,
  ask: (spec: PluginHostDialogAsk) => Promise<PluginHostDialogValue | "cancelled">,
): Promise<PluginHostDialogValue | "cancelled"> {
  const text = spec.message ? `${spec.title}\n${spec.message}` : spec.title;
  if (text.length <= MAX_ACTIVITY_TEXT) return ask(spec);
  const cards = parts(text, MAX_ACTIVITY_TEXT - PART_LINE).map(
    (part, at, all) => `${part.replace(/\n$/u, "")}\n(part ${at + 1} of ${all.length})`,
  );
  const last = cards.pop() ?? text;
  for (const title of cards) {
    const answer = await ask({
      kind: "dialog.ask",
      dialog: "confirm",
      title,
      confirmLabel: "Show the rest",
      declineLabel: spec.declineLabel ?? "No",
      ...(spec.timeoutSeconds === undefined ? {} : { timeoutSeconds: spec.timeoutSeconds }),
    });
    if (answer === "cancelled" || answer.confirmed !== true) return answer;
  }
  const { message: _message, ...question } = spec;
  return ask({ ...question, title: last });
}
