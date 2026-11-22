import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { TODO_OPERATIONS } from "../tools/todo.ts";

export type ToolProvider =
  | "responses"
  | "messages"
  | "generate-content"
  | "bedrock-converse"
  | "chat-completions";

export const INTENT_DESCRIPTION =
  "Optional: one short sentence telling the user why you are calling this tool. Use null to omit.";

const TODO_DESCRIPTION =
  "Keep a phased todo list for multi-step work. Operations: init (replace the list with phases of items), start (make one task the active one), done and drop (finish or abandon tasks), append (add items to a phase). Name tasks by their exact text. Only one task is in progress; call todo alongside your next real tool call, not on its own.";

const nullable = (schema: ControlObject): ControlObject => ({
  ...schema,
  type: [schema["type"] as string, "null"],
});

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
        "append: target phase (default: the active task's phase); done/drop: a whole phase.",
    }),
    task: nullable({ type: "string", description: "start/done/drop: the task's exact text." }),
    items: nullable({
      type: "array",
      maxItems: 256,
      description: "append: new task texts; done/drop: several task texts.",
      items: { type: "string" },
    }),
    intent: { type: ["string", "null"], description: INTENT_DESCRIPTION },
  },
  required: ["op", "phases", "phase", "task", "items", "intent"],
  additionalProperties: false,
};

function wrapTodo(provider: ToolProvider): ControlObject {
  const base = { name: "todo", description: TODO_DESCRIPTION };
  switch (provider) {
    case "responses":
      return { type: "function", ...base, parameters: TODO_SCHEMA, strict: true };
    case "chat-completions":
      return {
        type: "function",
        function: { ...base, parameters: TODO_SCHEMA, strict: true },
      };
    case "messages":
      return { ...base, input_schema: TODO_SCHEMA };
    case "generate-content":
      return { ...base, parametersJsonSchema: TODO_SCHEMA };
    case "bedrock-converse":
      return { toolSpec: { ...base, inputSchema: { json: TODO_SCHEMA } } };
  }
}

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
          wrapTodo(provider),
        ],
      };
    });
  }
  return [
    ...definitions.map((tool) => (isObject(tool) ? withIntent(provider, tool) : tool)),
    wrapTodo(provider),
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
  const required = Array.isArray(schema["required"])
    ? schema["required"].filter((key) => key !== "intent")
    : [];
  return { ...schema, properties, required: name === "todo" ? ["op"] : required };
}
