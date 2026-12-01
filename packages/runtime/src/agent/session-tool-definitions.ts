import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { HAR_OPERATIONS } from "../tools/har/tool.ts";
import { ASK_MODES } from "../tools/ask.ts";
import { WAIT_UNTIL } from "../tools/wait.ts";
import { TODO_OPERATIONS } from "../tools/todo.ts";

type ToolProvider =
  | "responses"
  | "messages"
  | "generate-content"
  | "bedrock-converse"
  | "chat-completions";

const INTENT_DESCRIPTION =
  "Optional: one short sentence telling the user why you are calling this tool. Use null to omit.";

const TODO_DESCRIPTION =
  "Phased todo list for multi-step work. init replaces it with phases of items; start makes one task active (exactly one is, the next pending one starts automatically when it finishes); done/drop finish or abandon tasks; rm deletes them; append adds items; view returns the list. Name tasks by exact text. Call alongside your next real tool call.";

const HAR_DESCRIPTION =
  "Query a HAR capture the user attached (a .har file). list: entries matching the filters, each with an index; entry: one request/response by index (headers, cookies, text bodies up to maxBytes; secrets are hidden); timings: totals, percentiles and the slowest requests for the matching entries. Name the file as source when several are attached.";

const ASK_DESCRIPTION =
  "Ask the user a question and wait for the answer, which comes back as the result. mode single: pick one option; multiple: pick any; text: a free-text answer. Give each choice a short label and optionally a one-line description. Name the option you recommend in recommended; it is also taken if the question times out. The user may skip or answer in their own words, so handle both. Use it only when you cannot continue without a decision and a sensible default is not enough.";

const WAIT_DESCRIPTION =
  "Wait for background commands (started with command background: true) and get their status, exit code and the end of their output. Returns when a watched job ends, every one has (until: all), or the timeout runs out; jobs keep running after a timeout, so call wait again or carry on with other work. A job that ended before the call is reported once, by the next wait; output beyond the tail is not repeated.";

const nullable = (schema: ControlObject): ControlObject => {
  const type = schema["type"];
  if (typeof type !== "string") throw new Error("a nullable schema needs a string type");
  return { ...schema, type: [type, "null"] };
};

/** Neutral schema; strict providers require every property listed, so unused ones are nullable. */
const TODO_SCHEMA: ControlObject = {
  type: "object",
  properties: {
    op: { type: "string", enum: [...TODO_OPERATIONS] },
    phases: nullable({
      type: "array",
      maxItems: 64,
      description: "init only: the new list as phases, each with at least one item.",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          items: { type: "array", maxItems: 256, items: { type: "string" } },
        },
        required: ["name", "items"],
        additionalProperties: false,
      },
    }),
    phase: nullable({
      type: "string",
      description:
        "append: target phase (default: the active task's phase); done/drop/rm: a whole phase.",
    }),
    task: nullable({ type: "string", description: "start/done/drop/rm: the task's exact text." }),
    items: nullable({
      type: "array",
      maxItems: 256,
      description: "append: new task texts; done/drop/rm: several task texts.",
      items: { type: "string" },
    }),
    intent: { type: ["string", "null"], description: INTENT_DESCRIPTION },
  },
  required: ["op", "phases", "phase", "task", "items", "intent"],
  additionalProperties: false,
};

const HAR_SCHEMA: ControlObject = {
  type: "object",
  properties: {
    op: { type: "string", enum: [...HAR_OPERATIONS] },
    source: nullable({
      type: "string",
      description: "The attached file's path; optional when only one is attached.",
    }),
    url: nullable({ type: "string", description: "Keep entries whose URL contains this text." }),
    method: nullable({ type: "string", description: "Keep entries with this HTTP method." }),
    status: nullable({
      type: "string",
      description: "Keep entries with this status code (404) or class (4xx).",
    }),
    mime: nullable({
      type: "string",
      description: "Keep entries whose response type contains this text.",
    }),
    limit: nullable({
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "list: most entries to return.",
    }),
    index: nullable({
      type: "integer",
      minimum: 0,
      description: "entry: the entry's index from list.",
    }),
    part: nullable({
      type: "string",
      enum: ["request", "response", "both"],
      description: "entry: which side to show (default both).",
    }),
    maxBytes: nullable({
      type: "integer",
      minimum: 1,
      maximum: 65536,
      description: "entry: most body bytes per side.",
    }),
    intent: { type: ["string", "null"], description: INTENT_DESCRIPTION },
  },
  required: [
    "op",
    "source",
    "url",
    "method",
    "status",
    "mime",
    "limit",
    "index",
    "part",
    "maxBytes",
    "intent",
  ],
  additionalProperties: false,
};

/** The `command` tool's `background` property; strict dialects list it as required (null = foreground). */
export const COMMAND_BACKGROUND_PROPERTY: ControlObject = {
  type: ["boolean", "null"],
  description:
    "true starts the command as a background job and returns its job id at once (same grant and approval); follow it with the wait tool. false or null runs it to completion.",
};

/** The `command` tool's `interactive` property: a background service that takes input. */
export const COMMAND_INTERACTIVE_PROPERTY: ControlObject = {
  type: ["boolean", "null"],
  description:
    "With background: true, true keeps the job's stdin open so you can write to @jobs/<job id>/stdin. Without it the command's stdin is empty. Ignored for foreground commands.",
};

const WAIT_SCHEMA: ControlObject = {
  type: "object",
  properties: {
    jobs: nullable({
      type: "array",
      maxItems: 16,
      items: { type: "string" },
      description: "Job ids from background commands; null waits for every job still running.",
    }),
    timeoutSeconds: nullable({
      type: "integer",
      minimum: 1,
      maximum: 600,
      description: "Longest wait in seconds (default 60). Jobs keep running when it runs out.",
    }),
    until: nullable({
      type: "string",
      enum: [...WAIT_UNTIL],
      description: "any (default): return when one watched job ends; all: when every one has.",
    }),
  },
  required: ["jobs", "timeoutSeconds", "until"],
  additionalProperties: false,
};

const ASK_SCHEMA: ControlObject = {
  type: "object",
  properties: {
    question: { type: "string", description: "The question, at most 1000 characters." },
    mode: { type: "string", enum: [...ASK_MODES] },
    options: nullable({
      type: "array",
      maxItems: 16,
      description: "single and multiple: the choices (unique labels). text: null.",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          description: nullable({ type: "string" }),
        },
        required: ["label", "description"],
        additionalProperties: false,
      },
    }),
    recommended: nullable({
      type: "array",
      maxItems: 16,
      items: { type: "string" },
      description: "Labels of the options you recommend; at most one for single.",
    }),
    timeoutSeconds: nullable({
      type: "integer",
      description:
        "Seconds to wait before the recommended option is taken; null uses the user's default.",
    }),
  },
  required: ["question", "mode", "options", "recommended", "timeoutSeconds"],
  additionalProperties: false,
};

function wrapNamed(
  provider: ToolProvider,
  name: string,
  description: string,
  schema: ControlObject,
): ControlObject {
  const base = { name, description };
  switch (provider) {
    case "responses":
      return { type: "function", ...base, parameters: schema, strict: true };
    case "chat-completions":
      return {
        type: "function",
        function: { ...base, parameters: schema, strict: true },
      };
    case "messages":
      return { ...base, input_schema: schema };
    case "generate-content":
      return { ...base, parametersJsonSchema: schema };
    case "bedrock-converse":
      return { toolSpec: { ...base, inputSchema: { json: schema } } };
  }
}

const sessionTools = (provider: ToolProvider): ControlObject[] => [
  wrapNamed(provider, "todo", TODO_DESCRIPTION, TODO_SCHEMA),
  wrapNamed(provider, "har", HAR_DESCRIPTION, HAR_SCHEMA),
  wrapNamed(provider, "ask", ASK_DESCRIPTION, ASK_SCHEMA),
  wrapNamed(provider, "wait", WAIT_DESCRIPTION, WAIT_SCHEMA),
];

function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Adds the optional `intent` property; strict definitions must list it as required (nullable). */
function withIntent(provider: ToolProvider, definition: ControlObject): ControlObject {
  const addTo = (core: ControlObject, schemaKey: string, strict: boolean): ControlObject => {
    const schema = core[schemaKey];
    if (!isObject(schema) || !isObject(schema["properties"]) || "intent" in schema["properties"])
      return core;
    const required = Array.isArray(schema["required"]) ? schema["required"] : [];
    return {
      ...core,
      [schemaKey]: {
        ...schema,
        properties: {
          ...schema["properties"],
          intent: { type: ["string", "null"], description: INTENT_DESCRIPTION },
        },
        ...(strict ? { required: [...required, "intent"] } : {}),
      },
    };
  };
  switch (provider) {
    case "responses":
      return addTo(definition, "parameters", definition["strict"] === true);
    case "chat-completions": {
      const core = definition["function"];
      return isObject(core)
        ? { ...definition, function: addTo(core, "parameters", core["strict"] === true) }
        : definition;
    }
    case "messages":
      return addTo(definition, "input_schema", false);
    case "generate-content":
      return addTo(definition, "parametersJsonSchema", false);
    case "bedrock-converse": {
      const spec = definition["toolSpec"];
      const input = isObject(spec) ? spec["inputSchema"] : undefined;
      if (!isObject(spec) || !isObject(input)) return definition;
      const json = addTo({ json: input["json"] ?? null }, "json", false);
      return { toolSpec: { ...spec, inputSchema: { ...input, json: json["json"] ?? null } } };
    }
  }
}

/**
 * Built-in tool table for one provider dialect: every tool gains the optional `intent` argument and
 * the `todo` tool is appended. Generate Content nests its functions in one group.
 */
export function withSessionTools(
  provider: ToolProvider,
  definitions: readonly ControlValue[],
): ControlValue[] {
  if (provider === "generate-content") {
    return definitions.map((group) => {
      if (!isObject(group) || !Array.isArray(group["functionDeclarations"])) return group;
      return {
        ...group,
        functionDeclarations: [
          ...group["functionDeclarations"].map((tool) =>
            isObject(tool) ? withIntent(provider, tool) : tool,
          ),
          ...sessionTools(provider),
        ],
      };
    });
  }
  return [
    ...definitions.map((tool) => (isObject(tool) ? withIntent(provider, tool) : tool)),
    ...sessionTools(provider),
  ];
}

/**
 * The schema a plugin loop is offered for a built-in tool: the presentation-only `intent` is
 * dropped, and `todo` asks for just its operation since a plugin has no strict-schema reason to
 * send every field.
 */
export function pluginOfferSchema(name: string, schema: ControlObject): ControlObject {
  const properties = isObject(schema["properties"]) ? { ...schema["properties"] } : {};
  delete properties["intent"];
  // A plugin loop runs commands to completion; background jobs belong to the host's own loops.
  delete properties["background"];
  delete properties["interactive"];
  const required = Array.isArray(schema["required"])
    ? schema["required"].filter(
        (key) => key !== "intent" && key !== "background" && key !== "interactive",
      )
    : [];
  return { ...schema, properties, required: name === "todo" ? ["op"] : required };
}
