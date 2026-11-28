import type { Operation, Spec } from "../../openapi/src/spec.ts";
import type { Override } from "./overrides.ts";

export interface Route {
  /** `GET /pets/{id}`, the key overrides use. */
  readonly key: string;
  readonly method: string;
  /** The path as the spec writes it, without the server prefix. */
  readonly template: string;
  readonly pattern: RegExp;
  /** The spec's operation; undefined for a route only the overrides file defines. */
  readonly op: Operation | undefined;
}

const escape = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** The path a spec's first server mounts the API under: `https://x.dev/v1` gives `/v1`. */
export function serverPrefix(spec: Spec): string {
  const first = spec.servers[0] ?? "";
  if (first.includes("{")) return "";
  let path = first;
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(first)) {
    try {
      path = new URL(first).pathname;
    } catch {
      return "";
    }
  }
  return path.startsWith("/") ? path.replace(/\/+$/u, "") : "";
}

function route(prefix: string, method: string, template: string, op: Operation | undefined): Route {
  const body = template
    .split("/")
    .map((part) => (/^\{[^}]+\}$/u.test(part) ? "([^/]+)" : escape(part)))
    .join("/");
  return {
    key: `${method} ${template}`,
    method,
    template,
    pattern: new RegExp(`^${escape(prefix)}${body === "/" ? "/?" : body}/?$`, "u"),
    op,
  };
}

/** Static segments beat parameters: `/pets/mine` is tried before `/pets/{id}`. */
const specificity = (item: Route) =>
  item.template.split("/").filter((part) => part.startsWith("{")).length;

/** The routes of a spec, plus the ones the overrides define that the spec does not. */
export function routesOf(
  spec: Spec,
  prefix: string,
  extra: Readonly<Record<string, Override>>,
): Route[] {
  const found = spec.operations.map((op) => route(prefix, op.method, op.path, op));
  for (const key of Object.keys(extra)) {
    const [method = "", template = ""] = key.split(" ");
    if (key !== "*" && !found.some((item) => item.key === key))
      found.push(route(prefix, method, template, undefined));
  }
  return found.toSorted((a, b) => specificity(a) - specificity(b));
}

export function match(routes: readonly Route[], method: string, path: string): Route | undefined {
  return routes.find((item) => item.method === method && item.pattern.test(path));
}

export const knowsPath = (routes: readonly Route[], path: string): boolean =>
  routes.some((item) => item.pattern.test(path));
