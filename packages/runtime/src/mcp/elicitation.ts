import { MAX_ACTIVITY_TEXT } from "../../../protocol/src/event-contract.ts";
import { showHidden } from "../redaction/hidden-text.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type {
  PluginHostDialogAsk,
  PluginHostDialogValue,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { AskedInFull } from "../tools/ask-in-full.ts";
import type { McpClientContext, McpClientFeature, McpClientReply } from "./client-requests.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

const MAX_FIELDS = 16;
const MAX_OPTIONS = 16;
const MAX_ATTEMPTS = 3;
/**
 * Most characters a form may put before the person, all its cards together and hidden characters
 * written out. A long form with real explanations fits; at about 17 full cards it is still one a
 * person can page through, and a server cannot make that go on for ever.
 */
const MAX_FORM = 16 * 1024;

interface Field {
  readonly key: string;
  readonly kind: "text" | "number" | "integer" | "boolean" | "choice";
  readonly title: string;
  readonly description: string;
  readonly required: boolean;
  readonly fallback?: string | number | boolean;
  readonly options: readonly { readonly label: string; readonly value: string }[];
  readonly min?: number;
  readonly max?: number;
}

/** Text from a server, shown to a person: hidden characters written out. */
const shown = (value: unknown): string =>
  typeof value === "string" ? showHidden(value.replaceAll("\r\n", "\n"), "\n") : "";

const bound = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const readAlike = (options: Field["options"]): boolean =>
  new Set(options.map((option) => option.label)).size < options.length;

function parseField(key: string, raw: unknown, required: boolean): Field | string {
  if (!isRecord(raw)) return "a field is not an object";
  const base = {
    key,
    required,
    title: shown(raw["title"]) || shown(key),
    description: shown(raw["description"]),
    options: [] as Field["options"],
  };
  const fallback = raw["default"];
  const withDefault =
    typeof fallback === "string" || typeof fallback === "number" || typeof fallback === "boolean"
      ? { fallback }
      : {};
  const choices = Array.isArray(raw["oneOf"]) ? raw["oneOf"] : raw["enum"];
  if (choices !== undefined) {
    if (!Array.isArray(choices) || choices.length < 1 || choices.length > MAX_OPTIONS)
      return "a choice field must offer 1 to 16 options";
    const names = Array.isArray(raw["enumNames"]) ? raw["enumNames"] : [];
    const options = choices.map((choice: unknown, at) => {
      if (isRecord(choice) && typeof choice["const"] === "string")
        return { value: choice["const"], label: shown(choice["title"]) };
      if (typeof choice === "string") return { value: choice, label: shown(names[at]) };
      return undefined;
    });
    if (options.some((option) => option === undefined)) return "a choice is not text";
    const valid = options.filter((option) => option !== undefined);
    const values = new Set(valid.map((option) => option.value));
    const labelled = valid.map((option) => ({
      value: option.value,
      label: option.label || shown(option.value),
    }));
    if (values.size !== valid.length || labelled.some((option) => option.label.trim() === ""))
      return "a choice field has repeated or empty options";
    const told = readAlike(labelled)
      ? valid.map(({ value }) => ({ value, label: shown(value) }))
      : labelled;
    // The answer comes back as a label, so two that read the same could send the wrong value.
    if (readAlike(told)) return "a choice field has options that read the same";
    if (told.some((option) => option.label.length > MAX_ACTIVITY_TEXT))
      return `an option is longer than ${MAX_ACTIVITY_TEXT} characters`;
    return { ...base, ...withDefault, kind: "choice", options: told };
  }
  switch (raw["type"]) {
    case "string": {
      const min = bound(raw["minLength"]);
      const max = bound(raw["maxLength"]);
      return {
        ...base,
        ...withDefault,
        kind: "text",
        ...(min === undefined ? {} : { min }),
        ...(max === undefined ? {} : { max }),
      };
    }
    case "number":
    case "integer": {
      const min = bound(raw["minimum"]);
      const max = bound(raw["maximum"]);
      return {
        ...base,
        ...withDefault,
        kind: raw["type"],
        ...(min === undefined ? {} : { min }),
        ...(max === undefined ? {} : { max }),
      };
    }
    case "boolean":
      return { ...base, ...withDefault, kind: "boolean" };
    default:
      return "a field has a type this client cannot ask";
  }
}

/** The form's fields in order, or why the request cannot be asked. */
function parseForm(
  params: ControlValue | undefined,
): { message: string; fields: Field[] } | string {
  if (!isRecord(params)) return "invalid elicitation parameters";
  if (params["mode"] !== undefined && params["mode"] !== "form")
    return "this client only asks forms, not other modes";
  const schema = params["requestedSchema"];
  if (!isRecord(schema) || schema["type"] !== "object" || !isRecord(schema["properties"]))
    return "the form has no properties";
  const required = new Set(Array.isArray(schema["required"]) ? schema["required"] : []);
  const entries = Object.entries(schema["properties"]);
  if (entries.length < 1 || entries.length > MAX_FIELDS) return "a form must have 1 to 16 fields";
  const fields: Field[] = [];
  for (const [key, raw] of entries) {
    const field = parseField(key, raw, required.has(key));
    if (typeof field === "string") return field;
    fields.push(field);
  }
  const message = shown(params["message"]);
  // A field's title is read twice: in the form's list of what it asks for, and on its own card.
  const drawn = fields.flatMap((field) => [
    field.title,
    field.title,
    ...hints(field),
    ...field.options.map((option) => option.label),
  ]);
  if (drawn.reduce((sum, text) => sum + text.length, message.length) > MAX_FORM)
    return `the form has more than ${MAX_FORM} characters of text for the person to read`;
  return { message, fields };
}

/** The server's default for a text or number field, only when it would pass as a typed answer. */
function usableDefault(field: Field): string | number | undefined {
  const { fallback } = field;
  if (typeof fallback !== (field.kind === "text" ? "string" : "number")) return undefined;
  return fit(field, String(fallback)).problem === undefined
    ? (fallback as string | number)
    : undefined;
}

/** What a field's card says under its title. */
function hints(field: Field): string[] {
  const fallback =
    field.kind === "boolean" || field.kind === "choice" ? field.fallback : usableDefault(field);
  return [
    field.description,
    field.required ? "" : "Optional.",
    fallback === undefined ? "" : `Default: ${shown(String(fallback))}`,
  ].filter(Boolean);
}

function typed(field: Field, line: string): { value?: string | number; problem?: string } {
  const text = line.trim();
  if (text === "") {
    const fallback = usableDefault(field);
    if (fallback !== undefined) return { value: fallback };
    return field.required ? { problem: "An answer is needed." } : {};
  }
  return fit(field, line);
}

function fit(field: Field, line: string): { value?: string | number; problem?: string } {
  const text = line.trim();
  if (field.kind === "text") {
    const { min, max } = field;
    if ((min !== undefined && text.length < min) || (max !== undefined && text.length > max))
      return { problem: `The answer must be ${min ?? 0} to ${max ?? "any number of"} characters.` };
    return { value: line };
  }
  const number = Number(text);
  if (!Number.isFinite(number) || (field.kind === "integer" && !Number.isInteger(number)))
    return { problem: field.kind === "integer" ? "Enter a whole number." : "Enter a number." };
  const { min, max } = field;
  if ((min !== undefined && number < min) || (max !== undefined && number > max))
    return { problem: `Enter a number from ${min ?? "any"} to ${max ?? "any"}.` };
  return { value: number };
}

const answered = (value: AskedInFull): value is PluginHostDialogValue =>
  typeof value !== "string" && value.outcome === "answered";

/** What the server hears of a question that got no answer: refused, or left alone. */
const unanswered = (value: AskedInFull): "decline" | "cancel" =>
  value === "refused" ? "decline" : "cancel";

type Asked = { readonly value?: string | number | boolean } | "decline" | "cancel";

/**
 * One confirm naming the server and showing its words, then one question per field. Values are
 * never logged, and only what the person typed or picked is sent back.
 */
export function elicitationFeature(context: McpClientContext): McpClientFeature {
  const name = shown(context.server.name);
  const seconds = () => context.policy().elicitationSeconds;
  const ask = (spec: PluginHostDialogAsk, signal: AbortSignal) => context.dialog(spec, signal);

  async function field(
    item: Field,
    at: number,
    total: number,
    signal: AbortSignal,
  ): Promise<Asked> {
    const title = `${name} asks (${at} of ${total}): ${item.title}`;
    const hint = hints(item);
    const timeoutSeconds = seconds();
    if (item.kind === "boolean") {
      const reply = await ask(
        {
          kind: "dialog.ask",
          dialog: "confirm",
          title,
          ...(hint.length > 0 ? { message: hint.join("\n") } : {}),
          confirmLabel: "Yes",
          declineLabel: "No",
          timeoutSeconds,
        },
        signal,
      );
      return answered(reply) ? { value: reply.confirmed === true } : unanswered(reply);
    }
    if (item.kind === "choice") {
      const reply = await ask(
        {
          kind: "dialog.ask",
          dialog: "select",
          title,
          ...(hint.length > 0 ? { message: hint.join("\n") } : {}),
          options: item.options.map((option) => ({ label: option.label })),
          timeoutSeconds,
        },
        signal,
      );
      if (!answered(reply)) return unanswered(reply);
      const chosen = item.options.find((option) => option.label === reply.selected[0]);
      return chosen ? { value: chosen.value } : "cancel";
    }
    let problem = "";
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const message = [...hint, problem].filter(Boolean);
      const reply = await ask(
        {
          kind: "dialog.ask",
          dialog: "input",
          title,
          ...(message.length > 0 ? { message: message.join("\n") } : {}),
          timeoutSeconds,
        },
        signal,
      );
      if (!answered(reply)) return unanswered(reply);
      const line = typed(item, reply.text ?? "");
      if (line.problem === undefined) return line.value === undefined ? {} : { value: line.value };
      problem = line.problem;
    }
    return "cancel";
  }

  async function form(
    params: ControlValue | undefined,
    signal: AbortSignal,
  ): Promise<McpClientReply> {
    const parsed = parseForm(params);
    if (typeof parsed === "string") return { error: { code: -32602, message: parsed } };
    const intro = await ask(
      {
        kind: "dialog.ask",
        dialog: "confirm",
        title: `${name} asks you for information`,
        message: [
          parsed.message,
          "",
          `It asks for: ${parsed.fields.map((item) => item.title).join(", ")}`,
          "What you answer is sent to this server.",
        ].join("\n"),
        confirmLabel: "Answer",
        declineLabel: "Decline",
        timeoutSeconds: seconds(),
      },
      signal,
    );
    if (!answered(intro)) return { result: { action: unanswered(intro) } };
    if (intro.confirmed !== true) return { result: { action: "decline" } };
    const content: Record<string, string | number | boolean> = {};
    for (const [at, item] of parsed.fields.entries()) {
      const asked = await field(item, at + 1, parsed.fields.length, signal);
      if (typeof asked === "string") return { result: { action: asked } };
      if (asked.value !== undefined) content[item.key] = asked.value;
    }
    return { result: { action: "accept", content } };
  }

  return {
    capability: { elicitation: { form: {} } },
    async handle(method, params, signal) {
      if (method !== "elicitation/create" || !context.policy().elicitation) return undefined;
      return form(params, signal);
    },
  };
}
