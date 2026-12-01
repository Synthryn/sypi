import type { ReactElement } from "react";
import type { ActionResult } from "../../actions/registry.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { postNotice } from "../../state/notice.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { PaletteSheet } from "../palette/sheet.tsx";
import { createStore, type Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { resumeSession } from "../library/index.tsx";
import { linkLine, pickItems, sessionFamily } from "./model.ts";
import { fill } from "../../text/template.ts";

/** The declared actions behind `/fork`, the palette's "fork from a message" and `/tree`. */
export const SESSION_FORK = "session.fork";
export const SESSION_FORK_PICK = "session.fork.pick";
export const SESSION_TREE = "session.tree";

/** One list the person picks from: the messages to fork from, or the sessions of a family. */
interface Sheet {
  readonly title: string;
  readonly placeholder: string;
  readonly items: readonly {
    readonly id: string;
    readonly label: string;
    readonly description: string;
  }[];
  readonly choose: (id: string) => void;
}

function Chooser({ sheet }: { readonly sheet: Store<Sheet | undefined> }): ReactElement | null {
  const current = useStore(sheet, (value) => value);
  const { config } = useEnvironment();
  if (current === undefined) return null;
  return (
    <PaletteSheet
      onClose={() => sheet.set(undefined)}
      title={current.title}
      placeholder={current.placeholder}
      emptyLabel={config.palette.emptyLabel}
      width={config.palette.width}
      detailsWidth={40}
      sources={[{ id: "fork", title: current.title, items: [...current.items] }]}
      onAction={(item) => {
        sheet.set(undefined);
        current.choose(item.id);
      }}
    />
  );
}

/**
 * `/fork` copies the conversation up to the last finished reply into a new session and switches to
 * it (`/fork pick`, or the palette entry, picks the message instead); `/tree` lists the session
 * family of the current session as a tree. Like the library it needs the runtime control, so it is
 * built per client.
 */
export function forkFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "fork",
    install({ slots, actions, client, config }) {
      const { control } = deps;
      const sheet = createStore<Sheet | undefined>(undefined);
      const words = () => config.get().fork;
      const fail = (reason: string): ActionResult => {
        postNotice(client, fill(words().failed, { reason }));
        return { ok: false, reason };
      };
      let busy = false;

      async function fork(messageId?: string): Promise<ActionResult> {
        const forkControl = control.fork;
        if (forkControl === undefined) return fail(words().unavailable);
        if (busy) return { ok: true };
        busy = true;
        try {
          const ui = words();
          const activeId = client.get().activeSessionId ?? "";
          const title = client.get().entities.sessions[activeId]?.title ?? "";
          const result = await forkControl.fork({
            ...(messageId === undefined ? {} : { messageId }),
            name: fill(ui.nameTemplate, { title }),
            excerptChars: ui.excerptChars,
          });
          if (!result.ok) return fail(result.reason);
          client.switchSession(result.sessionId);
          postNotice(client, fill(ui.forkedNotice, { excerpt: result.excerpt }));
          return { ok: true };
        } finally {
          busy = false;
        }
      }

      function pick(): ActionResult {
        const ui = words();
        const sessionId = client.get().activeSessionId ?? "";
        const items = pickItems(client.get(), sessionId, ui);
        sheet.set({
          title: ui.pickTitle,
          placeholder: items.length === 0 ? ui.pickEmpty : ui.pickPlaceholder,
          items,
          choose: (id) => void fork(id),
        });
        return { ok: true };
      }

      /** Switches to a session of the tree the way the library does. */
      async function open(id: string): Promise<void> {
        const known = (await control.library?.list())?.find((session) => session.id === id);
        if (known === undefined || id === client.get().activeSessionId) return;
        const result = await resumeSession(control, client, known);
        if (!result.ok) fail(result.reason);
      }
      async function tree(): Promise<ActionResult> {
        const ui = words();
        const activeId = client.get().activeSessionId ?? "";
        const [sessions, links] = await Promise.all([
          control.library?.list() ?? Promise.resolve([]),
          control.fork?.links() ?? Promise.resolve([]),
        ]);
        const rows = sessionFamily(sessions, links, activeId);
        sheet.set({
          title: ui.treeTitle,
          placeholder: rows.length === 0 ? ui.treeEmpty : ui.treePlaceholder,
          items: rows.map(({ session, depth, link }) => ({
            id: session.id,
            label: `${ui.treeIndent.repeat(Math.max(0, depth - 1))}${depth > 0 ? ui.treeBranch : ""}${session.title ?? config.get().library.untitled}`,
            description: [
              session.id === activeId ? ui.treeCurrent : "",
              link === undefined ? "" : linkLine(link, config.get()),
            ]
              .filter((part) => part !== "")
              .join(" · "),
          })),
          choose: (id) => void open(id),
        });
        return { ok: true };
      }

      const registration = slots.register({
        slot: "palette",
        owner: "fork",
        op: { kind: "add" },
        render: () => <Chooser sheet={sheet} />,
      });
      const undo = [
        actions.provide({
          id: SESSION_FORK,
          title: "Fork session",
          run(argument) {
            const word = argument?.trim() ?? "";
            if (word === "") return fork();
            return word === words().pickWord ? pick() : fork(word);
          },
        }),
        actions.provide({ id: SESSION_FORK_PICK, title: "Fork from a message", run: pick }),
        actions.provide({ id: SESSION_TREE, title: "Session tree", run: tree }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        if (registration.ok) registration.registration.dispose();
        sheet.set(undefined);
      };
    },
  };
}
