import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { PluginHostJson } from "sypi/sdk/host";
import { FRAMEWORKS, type Framework } from "./config.ts";
import type { TestCase } from "./model.ts";
import { Refusal } from "./plan.ts";

/** What a caller asks for: a selection and optionally the framework to use. */
export interface Request {
  readonly file: string | undefined;
  readonly name: string | undefined;
  /** Run the tests that failed last time. */
  readonly onlyFailed: boolean;
  /** Run exactly these (failed) tests. */
  readonly subset?: readonly TestCase[];
  readonly framework?: Framework | undefined;
}

/** A tool call's arguments checked against what its schema allows. */
export function checkedInput(input: PluginHostJson): {
  framework: Framework | undefined;
  file: string | undefined;
  name: string | undefined;
  onlyFailed: boolean;
} {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  const { framework, file, name, onlyFailed, ...rest } = input as Record<string, PluginHostJson>;
  if (Object.keys(rest).length > 0) throw new Refusal("Invalid input");
  if (framework !== undefined && !FRAMEWORKS.includes(framework as Framework))
    throw new Refusal(`framework must be one of ${FRAMEWORKS.join(", ")}`);
  if (
    file !== undefined &&
    (typeof file !== "string" || file === "" || file.length > 512 || file.includes("\0"))
  )
    throw new Refusal("file must be a workspace-relative path");
  if (onlyFailed !== undefined && typeof onlyFailed !== "boolean")
    throw new Refusal("onlyFailed must be true or false");
  if (onlyFailed === true && (file !== undefined || name !== undefined))
    throw new Refusal("onlyFailed cannot be combined with file or name");
  return {
    framework: framework as Framework | undefined,
    file: file as string | undefined,
    name: nameOf(name),
    onlyFailed: onlyFailed === true,
  };
}

/** A test-name filter checked so it cannot be taken for an option or span lines. */
export function nameOf(name: PluginHostJson | undefined): string | undefined {
  if (name === undefined) return undefined;
  if (
    typeof name !== "string" ||
    name === "" ||
    name.length > 200 ||
    ["\0", "\r", "\n"].some((c) => name.includes(c))
  )
    throw new Refusal("name must be a test-name filter of 1-200 characters on one line");
  if (name.startsWith("-")) throw new Refusal("name must not start with a dash");
  return name;
}

/** `path` as a workspace-relative file or folder that exists, or undefined. */
export function inside(root: string, path: string): string | undefined {
  try {
    const real = realpathSync(isAbsolute(path) ? path : resolve(root, path));
    const rel = relative(root, real);
    if (rel.startsWith("..") || isAbsolute(rel)) return undefined;
    return rel === "" ? "." : rel.split(sep).join("/");
  } catch {
    return undefined;
  }
}

/** A request for everything, with `extra` narrowing it. */
export const everything = (extra: Partial<Request> = {}): Request => ({
  file: undefined,
  name: undefined,
  onlyFailed: false,
  ...extra,
});
