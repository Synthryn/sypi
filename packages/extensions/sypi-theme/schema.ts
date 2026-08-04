/**
 * sypi-theme/schema — the published contract a user authors a theme against.
 * Generated from the role vocabulary rather than maintained beside it, so the
 * schema cannot drift from what actually loads.
 */
import { ROLE_DOC, ROLES } from "./roles.ts";

/** The one role a theme may omit; it falls back to `thinkingXhigh`. */
const OPTIONAL_ROLE = "thinkingMax";

const COLOR_VALUE = {
  oneOf: [
    {
      type: "string",
      description:
        'A hex colour (#rrggbb), the name of an entry in `vars`, or "" for the terminal default',
    },
    {
      type: "integer",
      minimum: 0,
      maximum: 255,
      description: "A palette index; 0-15 are the sixteen colours the terminal itself owns",
    },
  ],
} as const;

/** The theme schema as a JSON Schema document. */
export function themeSchema(): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const role of ROLES) {
    properties[role] = { $ref: "#/$defs/colorValue", description: ROLE_DOC[role] };
  }
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "sypi theme",
    description:
      "A theme answers every semantic role the interface names. A theme missing a " +
      "role does not load: there is no per-role fallback, because a silently " +
      "defaulted role renders a warning as ordinary text.",
    type: "object",
    required: ["name", "canvas", "colors"],
    additionalProperties: false,
    properties: {
      $schema: { type: "string" },
      name: {
        type: "string",
        pattern: "^[^/]+$",
        description: 'Theme name. No "/": that separator selects a light/dark pair.',
      },
      canvas: {
        enum: ["dark", "light"],
        description:
          "Shared application canvas family. Every ordinary surface uses this family canvas.",
      },
      vars: {
        type: "object",
        description: "Named colours the roles reference, so a palette is stated once",
        additionalProperties: { $ref: "#/$defs/colorValue" },
      },
      colors: {
        type: "object",
        description: "Every role this theme answers",
        required: ROLES.filter((role) => role !== OPTIONAL_ROLE),
        additionalProperties: false,
        properties,
      },
      export: {
        type: "object",
        description: "Optional page chrome for HTML export",
        additionalProperties: false,
        properties: {
          pageBg: { $ref: "#/$defs/colorValue", description: "Page background" },
          cardBg: { $ref: "#/$defs/colorValue", description: "Card background" },
          infoBg: { $ref: "#/$defs/colorValue", description: "Info-section background" },
        },
      },
    },
    $defs: { colorValue: COLOR_VALUE },
  };
}
