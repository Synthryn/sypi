import type { ContributionDescriptor } from "sypi/sdk/contributions";

export const reviewHandler = {
  id: "review",
  inputContract: "plan-review-input-v1",
  outputContract: "plan-review-output-v1",
};
const text = { type: "string" as const, minLength: 1, maxLength: 2048 };
export const reviewTool = {
  kind: "tool",
  contributionId: "review",
  description:
    "Read the pending plan change-review request with mode inspect. Read only its named files using core read tools, review supplied text against EVERY requested stage, then submit with mode submit. Never execute commands, modify files, approve execution, or select a reviewer. Findings are advisory model output, not trusted approval.",
  handler: reviewHandler,
  inputSchemaRevision: "plan-review-input-v1",
  outputSchemaRevision: "plan-review-output-v1",
  inputSchema: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["inspect", "submit"] },
      requestId: text,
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
    required: ["mode"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: { text: { type: "string", maxLength: 12000 } },
    required: ["text"],
    additionalProperties: false,
  },
  consent: { family: "plugin", capability: "tool.invoke" },
} satisfies ContributionDescriptor;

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
