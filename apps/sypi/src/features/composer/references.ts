import { META_KIND_NAMES } from "../../../../../packages/protocol/src/meta-address.ts";
import type { ComposerInputConfig } from "../../config/domains/composer-input.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Candidate } from "./providers.ts";

/** An issue or pull request the repository offers, named by the address that reads it. */
export interface Reference {
  readonly address: string;
  readonly number: number;
  readonly title: string;
  readonly what: "issue" | "pull request";
}

type Reader = Pick<RuntimeControl, "readAddress" | "addressKinds">;

const LISTED_FOR_MS = 30_000;
/** Most text one attached reference adds to a prompt. */
const MAX_ATTACHED = 16_000;
const MAX_ATTACHED_REFS = 5;

/**
 * Issues and pull requests through the runtime's address router, never through a named package:
 * the kind that lists both is the one the setting names or, when it is empty, the enabled kind
 * whose own listing offers `issues` and `pulls`.
 */
export function createReferences(control: Reader, config: () => ComposerInputConfig) {
  let found: { readonly kinds: string; readonly kind: string | undefined } | undefined;
  let listed: { at: number; kind: string; items: Promise<readonly Reference[]> } | undefined;

  async function kind(): Promise<string | undefined> {
    const chosen = config().refAddress;
    if (chosen !== "") return chosen;
    const kinds = ((await control.addressKinds?.()) ?? []).filter(
      (name) => !META_KIND_NAMES.includes(name),
    );
    const key = kinds.join(",");
    if (found?.kinds === key) return found.kind;
    let match: string | undefined;
    for (const name of kinds) {
      const reply = await control.readAddress?.(`@${name}`);
      if (reply?.ok === true && /\/issues\b/u.test(reply.text) && /\/pulls\b/u.test(reply.text)) {
        match = name;
        break;
      }
    }
    found = { kinds: key, kind: match };
    return match;
  }

  async function read(name: string, view: "issues" | "pulls"): Promise<Reference[]> {
    const reply = await control.readAddress?.(
      `@${name}/${view}?state=open&limit=${config().refMaxResults}`,
    );
    if (reply?.ok !== true) return [];
    const lines = reply.text.split("\n");
    const head = lines.findIndex((line) => /^# \| title(?: \||$)/u.test(line));
    if (head < 0) return [];
    const width = (lines[head] ?? "").split(" | ").length;
    const items: Reference[] = [];
    for (const line of lines.slice(head + 1)) {
      if (line.trim() === "") break;
      const cells = line.split(" | ");
      const number = Number(cells[0]);
      if (!Number.isSafeInteger(number) || cells.length < width) continue;
      items.push({
        address: `@${name}/${view}/${number}`,
        number,
        title: cells.slice(1, cells.length - (width - 2)).join(" | "),
        what: view === "issues" ? "issue" : "pull request",
      });
    }
    return items;
  }

  return {
    kind,
    /** The open issues and pull requests, newest first as the package lists them; kept briefly so typing does not re-ask. */
    async list(signal: AbortSignal): Promise<readonly Reference[]> {
      const name = await kind();
      if (name === undefined) return [];
      if (listed?.kind !== name || Date.now() - listed.at >= LISTED_FOR_MS) {
        listed = {
          at: Date.now(),
          kind: name,
          items: Promise.all([read(name, "issues"), read(name, "pulls")]).then((both) =>
            both.flat(),
          ),
        };
      }
      signal.throwIfAborted();
      return listed.items;
    },
    /** The text each reference in `text` names, as the runtime reads it for this person. */
    async attached(text: string): Promise<string> {
      const refs = [
        ...new Set(
          [...text.matchAll(/(?<=^|\s)@([a-z0-9-]+)\/(?:issues|pulls)\/\d+(?=\s|$)/gu)].map(
            (match) => match[0],
          ),
        ),
      ].slice(0, MAX_ATTACHED_REFS);
      if (refs.length === 0) return "";
      const name = await kind();
      const parts: string[] = [];
      for (const address of refs) {
        if (!address.startsWith(`@${name}/`)) continue;
        const reply = await control.readAddress?.(address);
        if (reply?.ok !== true) continue;
        const body =
          reply.text.length > MAX_ATTACHED
            ? `${reply.text.slice(0, MAX_ATTACHED)}\n(cut)`
            : reply.text;
        parts.push(`${address}\n${body}`);
      }
      return parts.join("\n\n");
    },
  };
}

export type References = ReturnType<typeof createReferences>;

/** The popover rows for the typed number: numbers that start with it, newest first as listed. */
export function referenceCandidates(
  items: readonly Reference[],
  query: string,
  config: Pick<ComposerInputConfig, "refPrefix" | "refMaxResults">,
): Candidate[] {
  return items
    .filter((item) => String(item.number).startsWith(query))
    .slice(0, config.refMaxResults)
    .map((item) => ({
      key: item.address,
      label: `${config.refPrefix}${item.number}`,
      aliases: [],
      detail: `${item.what} · ${item.title}`,
      replacement: `${item.address} `,
      exact: false,
      folder: false,
      icon: "",
    }));
}

/**
 * The control with the issues and pull requests a prompt names (`@<kind>/issues/12`) read by the
 * runtime and added after the prompt; a reference that cannot be read stays as typed text.
 */
export function withReferences(
  control: RuntimeControl,
  deps: { readonly config: () => ComposerInputConfig; readonly references: References },
): RuntimeControl {
  const send: RuntimeControl["send"] = async (text, attachments, images) => {
    const extra = deps.config().refEnabled ? await deps.references.attached(text) : "";
    return control.send(extra === "" ? text : `${text}\n\n${extra}`, attachments, images);
  };
  return new Proxy(control, {
    get: (target, key) => (key === "send" ? send : Reflect.get(target, key)),
  });
}
