import { NAME } from "./config.ts";
import type { ImportResult } from "./imports.ts";
import { StoreError, type Collection, type SavedRequest, type Store } from "./store.ts";
import { SECRET_NAME } from "./vars.ts";

const VARIABLE = /^[A-Za-z][\w.-]{0,63}$/u;

export function requestName(value: string): string {
  const name = value.trim();
  if (name === "" || name.length > 80 || /[\n\r]/u.test(name) || name === "__proto__")
    throw new StoreError("A request name is 1 to 80 characters on one line.");
  return name;
}
const envName = (value: string): string => {
  if (!NAME.test(value))
    throw new StoreError(
      `Environment name “${value}” is not allowed: use letters, digits, space, dot, dash or underscore.`,
    );
  return value;
};
export const SECRET_HINT =
  "looks like a credential. Store it on the destination's credential instead (Plugins → destination credentials): the host adds the header and the plugin never sees the value.";

export function saveRequest(
  store: Store,
  collection: string,
  saved: SavedRequest,
  previous?: string,
): string {
  const name = requestName(saved.name);
  return store.edit(collection, (found) => {
    if (previous !== undefined && previous !== name)
      Reflect.deleteProperty(found.requests, previous);
    const replaced = found.requests[name] !== undefined && previous !== name;
    found.requests[name] = { ...saved, name };
    return `${previous === name || replaced ? "Updated" : "Saved"} ${saved.method} ${name} in ${collection}.`;
  });
}

export function deleteRequest(store: Store, collection: string, name: string): string {
  return store.edit(collection, (found) => {
    if (found.requests[name] === undefined)
      throw new StoreError(`No saved request “${name}” in ${collection}.`);
    Reflect.deleteProperty(found.requests, name);
    return `Deleted ${name} from ${collection}.`;
  });
}

export interface EnvChange {
  readonly env: string;
  readonly name?: string | undefined;
  readonly value?: string | undefined;
  readonly remove?: boolean | undefined;
  readonly activate?: boolean | undefined;
  readonly deleteEnv?: boolean | undefined;
}

/** Sets or removes a variable, activates an environment or deletes it; returns what was done. */
export function changeEnv(store: Store, collection: string, change: EnvChange): string {
  const env = envName(change.env);
  return store.edit(collection, (found) => {
    const done: string[] = [];
    if (change.deleteEnv) {
      if (found.environments[env] === undefined)
        throw new StoreError(`No environment “${env}” in ${collection}.`);
      Reflect.deleteProperty(found.environments, env);
      if (found.env === env) found.env = "";
      return `Deleted environment ${env}.`;
    }
    const variables = (found.environments[env] ??= {});
    if (change.name !== undefined) {
      if (!VARIABLE.test(change.name))
        throw new StoreError(
          "A variable name starts with a letter and uses letters, digits, dot, dash and underscore (up to 64).",
        );
      if (SECRET_NAME.test(change.name))
        throw new StoreError(`The variable “${change.name}” ${SECRET_HINT}`);
      if (change.remove) {
        Reflect.deleteProperty(variables, change.name);
        done.push(`removed ${change.name}`);
      } else {
        if (change.value === undefined || change.value.length > 2000)
          throw new StoreError("A variable value is up to 2000 characters.");
        variables[change.name] = change.value;
        done.push(`${change.name} set`);
      }
    }
    if (change.activate || found.env === "") {
      found.env = env;
      if (change.activate) done.push("now active");
    }
    return `${env}: ${done.join(", ") || "created"}.`;
  });
}

/** Adds imported requests (and a .http file's variables) to a collection. */
export function importInto(
  store: Store,
  collection: string,
  parsed: ImportResult,
  overwrite: boolean,
) {
  const notes = [...parsed.notes];
  const names: string[] = [];
  if (parsed.requests.length === 0)
    throw new StoreError(
      `Nothing to import: ${notes[0] ?? "no request lines (GET https://…) found."}`,
    );
  store.edit(collection, (found: Collection) => {
    for (const request of parsed.requests) {
      let name = requestName(request.name);
      if (found.requests[name] !== undefined && !overwrite) {
        let suffix = 2;
        while (found.requests[`${name.slice(0, 74)} ${suffix}`] !== undefined) suffix++;
        name = `${name.slice(0, 74)} ${suffix}`;
      }
      found.requests[name] = {
        name,
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: request.body,
        description: "",
      };
      names.push(name);
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase()))
        notes.push(
          `${name}: ${request.method} was imported but cannot be sent: the network layer supports GET, POST, PUT, PATCH and DELETE.`,
        );
    }
    const variables = Object.entries(parsed.variables);
    if (variables.length > 0) {
      const env = found.env === "" ? "default" : found.env;
      const target = (found.environments[env] ??= {});
      found.env = env;
      for (const [key, value] of variables) {
        if (!VARIABLE.test(key) || SECRET_NAME.test(key))
          notes.push(
            `Variable ${key} was not imported: it ${SECRET_NAME.test(key) ? SECRET_HINT : "has an unsupported name."}`,
          );
        else target[key] = value.slice(0, 2000);
      }
    }
  });
  return { names, notes: notes.slice(0, 10) };
}
