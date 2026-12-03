import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type {
  PluginHostDialogAsk,
  PluginHostDialogValue,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { McpClientContext, McpClientFeature, McpClientReply } from "./client-requests.ts";

const MAX_FIELDS = 16;
const MAX_OPTIONS = 16;
const MAX_ATTEMPTS = 3;
const MAX_MESSAGE = 1000;
const MAX_LABEL = 300;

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Text from a server, shown to a person: no control characters, bounded. */
function shown(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value
    .split("")
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code === 10 || (code >= 32 && code !== 127);
    })
    .join("")
    .slice(0, max);
}

const bound = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

function parseField(key: string, raw: unknown, required: boolean): Field | string {
  if (!isRecord(raw)) return "a field is not an object";
  const base = {
    key,
    required,
    title: shown(raw["title"], MAX_LABEL) || shown(key, MAX_LABEL),
    description: shown(raw["description"], MAX_LABEL),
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
        return { value: choice["const"], label: shown(choice["title"], MAX_LABEL) };
      if (typeof choice === "string") return { value: choice, label: shown(names[at], MAX_LABEL) };
      return undefined;
    });
    if (options.some((option) => option === undefined)) return "a choice is not text";
    const valid = options.filter((option) => option !== undefined);
    const values = new Set(valid.map((option) => option.value));
    const labelled = valid.map((option) => ({
      value: option.value,
      label: option.label || shown(option.value, MAX_LABEL),
    }));
    const distinct = new Set(labelled.map((option) => option.label)).size === labelled.length;
    if (values.size !== valid.length || labelled.some((option) => option.label === ""))
      return "a choice field has repeated or empty options";
    return {
      ...base,
      ...withDefault,
      kind: "choice",
      options: distinct ? labelled : labelled.map((option) => ({ ...option, label: option.value })),
    };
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
  return { message: shown(params["message"], MAX_MESSAGE), fields };
}

/** The server's default for a text or number field, only when it would pass as a typed answer. */
function usableDefault(field: Field): string | number | undefined {
  const { fallback } = field;
  if (typeof fallback !== (field.kind === "text" ? "string" : "number")) return undefined;
  return fit(field, String(fallback)).problem === undefined
    ? (fallback as string | number)
    : undefined;
}

/** What one typed line means for a field, or why it does not fit. */
function typed(field: Field, line: string): { value?: string | number; problem?: string } {
  const text = line.trim();
  if (text === "") {
    const fallback = usableDefault(field);
    if (fallback !== undefined) return { value: fallback };
    return field.required ? { problem: "An answer is needed." } : {};
  }
  return fit(field, line);
}

/** A non-blank line checked against the field's type and bounds. */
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

const answered = (value: PluginHostDialogValue | "cancelled"): value is PluginHostDialogValue =>
  value !== "cancelled" && value.outcome === "answered";

type Asked = { readonly value?: string | number | boolean } | "cancel";

/**
 * Asks a server's form in the app: first whether to answer at all (naming the server and showing its
 * words), then one question per field. An answer, a decline, or a cancel goes back; values are never
 * logged and only the answers the person typed or picked leave. Only form requests are asked.
 */
export function elicitationFeature(context: McpClientContext): McpClientFeature {
  const name = shown(context.server.name, 80);
  const seconds = () => context.policy().elicitationSeconds;
  const ask = (spec: PluginHostDialogAsk, signal: AbortSignal) => context.dialog(spec, signal);

  async function field(
    item: Field,
    at: number,
    total: number,
    signal: AbortSignal,
  ): Promise<Asked> {
    const title = `${name} asks (${at} of ${total}): ${item.title}`;
    // Text and numbers advertise only a default that would pass as a typed answer.
    const shownDefault =
      item.kind === "text" || item.kind === "integer" || item.kind === "number"
        ? usableDefault(item)
        : item.fallback;
    const hint = [
      item.description,
      item.required ? "" : "Optional.",
      shownDefault === undefined ? "" : `Default: ${String(shownDefault)}`,
    ].filter(Boolean);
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
      return answered(reply) ? { value: reply.confirmed === true } : "cancel";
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
      if (!answered(reply)) return "cancel";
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
      if (!answered(reply)) return "cancel";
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
    if (intro === "cancelled" || intro.outcome !== "answered")
      return { result: { action: "cancel" } };
    if (intro.confirmed !== true) return { result: { action: "decline" } };
    const content: Record<string, string | number | boolean> = {};
    for (const [at, item] of parsed.fields.entries()) {
      const asked = await field(item, at + 1, parsed.fields.length, signal);
      if (asked === "cancel") return { result: { action: "cancel" } };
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
