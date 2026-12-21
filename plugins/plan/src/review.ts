import type { ToolSchema } from "@synthryn/sypi/sdk/contributions";

const text = { type: "string" as const, minLength: 1, maxLength: 2048 };
export const reviewResultSchema = {
  type: "object",
  properties: {
    files: {
      type: "array",
      maxItems: 16,
      items: {
        type: "object",
        properties: { path: text, text: { type: "string", maxLength: 8192 } },
        required: ["path", "text"],
        additionalProperties: false,
      },
    },
    stages: {
      type: "array",
      maxItems: 16,
      items: {
        type: "object",
        properties: {
          stage: text,
          findings: {
            type: "array",
            maxItems: 16,
            items: {
              type: "object",
              properties: {
                severity: { type: "string", enum: ["info", "warning", "error"] },
                location: text,
                text,
              },
              required: ["severity", "location", "text"],
              additionalProperties: false,
            },
          },
        },
        required: ["stage", "findings"],
        additionalProperties: false,
      },
    },
  },
  required: ["files", "stages"],
  additionalProperties: false,
} satisfies ToolSchema;

export type Review = {
  id: string;
  paths: string[];
  stages: string[];
  result: null | {
    files: { path: string; text: string }[];
    stages: {
      stage: string;
      findings: { severity: "info" | "warning" | "error"; location: string; text: string }[];
    }[];
  };
};
export function reviewPaths(value: string): string[] {
  const paths = value.split(",").map((path) => path.trim());
  if (
    paths.length > 16 ||
    new Set(paths).size !== paths.length ||
    paths.some(
      (path) =>
        !path ||
        Buffer.byteLength(path) > 512 ||
        path.startsWith("/") ||
        path.split("/").includes(".."),
    )
  )
    throw new Error("Use 1–16 unique workspace-relative file names separated by commas");
  return paths;
}
