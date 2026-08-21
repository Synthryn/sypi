export type JsonSchemaPrimitive = boolean | number | string | null;

export interface JsonSchemaMap {
  readonly [key: string]: JsonSchemaNode;
}

export interface JsonSchemaNode {
  readonly $ref?: string;
  readonly type?: "array" | "boolean" | "integer" | "null" | "number" | "object" | "string";
  readonly const?: JsonSchemaPrimitive;
  readonly enum?: readonly JsonSchemaPrimitive[];
  readonly oneOf?: readonly JsonSchemaNode[];
  readonly properties?: JsonSchemaMap;
  readonly required?: readonly string[];
  readonly additionalProperties?: false;
  readonly items?: JsonSchemaNode;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
}

export interface JsonSchemaDocument extends JsonSchemaNode {
  readonly $schema: "https://json-schema.org/draft/2020-12/schema";
  readonly $id: string;
  readonly title: string;
  readonly $defs: JsonSchemaMap;
}
