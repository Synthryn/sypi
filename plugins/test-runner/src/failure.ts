import { comparisonOf } from "./compare.ts";
import { locate, type Failure } from "./model.ts";
import { clip } from "@synthryn/sypi/sdk/host";

const FRAME = /^\s*(?:at |❯ |\(?node:)/u;
const MAX_DETAILS = 4000;

/**
 * A failure from the text a framework printed for it: the first line is the message, stack frames are
 * left out of the details, the first frame inside the workspace is the location and an equality
 * message gives the expected and actual sides. `known` supplies what the text cannot tell.
 */
export function failureOf(
  root: string,
  text: string,
  known: Partial<Pick<Failure, "file" | "line" | "expected" | "actual">> = {},
  /** A stack that only serves to find the failing line, not to be shown. */
  stack = "",
): Failure {
  const lines = text.split("\n");
  const body = lines
    .filter((line) => !FRAME.test(line))
    .join("\n")
    .trim();
  const where = locate(root, `${text}\n${stack}`);
  const sides = comparisonOf(body);
  return {
    message: clip((body.split("\n").find((line) => line.trim() !== "") ?? "failed").trim(), 400),
    details: clip(body, MAX_DETAILS),
    file: where?.file ?? known.file ?? "",
    line: where?.line ?? known.line ?? 0,
    expected: known.expected ?? sides?.expected,
    actual: known.actual ?? sides?.actual,
  };
}
