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
import { BranchSwitch, type BranchProps } from "./branch-switch.tsx";
import {
  branchGroups,
  currentBranch,
  filterFamily,
  linkLine,
  pickItems,
  pointMessage,
  sessionFamily,
  type BranchGroup,
} from "./model.ts";
import { branchRequest, type LeftBranch } from "./summary.ts";
import { QuestionSheet, closeOnSessionChange, type Question } from "../question-sheet.tsx";
import { fill } from "../../text/template.ts";

/** The declared actions behind `/fork`, the palette's "fork from a message" and `/tree`. */
export const SESSION_FORK = "session.fork";
export const SESSION_FORK_PICK = "session.fork.pick";
export const SESSION_TREE = "session.tree";
export const SESSION_FORK_SUMMARY = "session.fork.summary";
export const SESSION_BRANCH_PREVIOUS = "session.branch.previous";
export const SESSION_BRANCH_NEXT = "session.branch.next";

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
      const question = createStore<Question | undefined>(undefined);
      const sheet = createStore<Sheet | undefined>(undefined);
      const words = () => config.get().fork;
      const fail = (reason: string): ActionResult => {
        postNotice(client, fill(words().failed, { reason }));
        return { ok: false, reason };
      };
      let busy = false;
      /** The branch the last fork from an earlier message left behind, for /fork-summary. */
      let left: LeftBranch | undefined;
      let asks = 0;
      /** The branch groups of the session family, read again whenever another session is served. */
      const groups = createStore<readonly BranchGroup[]>([]);
      let reading = 0;
      async function refreshGroups(): Promise<void> {
        const mine = (reading += 1);
        try {
          const [sessions, links] = await Promise.all([
            control.library?.list() ?? Promise.resolve([]),
            control.fork?.links() ?? Promise.resolve([]),
          ]);
          if (mine === reading) groups.set(branchGroups(sessions, links));
        } catch {
          // Callers fire this and forget it: a runtime that is gone (quit) or refuses keeps the groups as read.
        }
      }

      /** The other branch's summary, from the handoff summary model, sent as this session's next message. */
      async function summarizeLeft(): Promise<ActionResult> {
        const ui = words();
        const branch = left;
        const handoff = control.handoff;
        if (branch === undefined) {
          postNotice(client, ui.summaryNothing);
          return { ok: false, reason: ui.summaryNothing };
        }
        const failed = (reason: string): ActionResult => {
          postNotice(client, fill(ui.summaryFailed, { reason }));
          return { ok: false, reason };
        };
        if (handoff === undefined) return failed(ui.unavailable);
        const request = branchRequest(client.get(), branch, ui, config.get().handoff);
        if (request === undefined) return failed(ui.summaryNothing);
        left = undefined;
        const outcome = await handoff.summarize(`fork-${(asks += 1)}`, {
          ...request,
          role: config.get().handoff.modelRole,
        });
        if (outcome.status === "cancelled") return { ok: true };
        if (outcome.status === "failed") return failed(outcome.reason);
        const sent = await control.send(fill(ui.summarySeed, { summary: outcome.text.trim() }));
        return sent.ok ? { ok: true } : failed(sent.reason);
      }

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
          void refreshGroups();
          postNotice(client, fill(ui.forkedNotice, { excerpt: result.excerpt }));
          left =
            messageId === undefined || ui.summarize === "never"
              ? undefined
              : { sessionId: activeId, messageId };
          if (left !== undefined && ui.summarize === "always") return await summarizeLeft();
          if (left !== undefined && ui.summarize === "ask" && ui.summaryOffer.trim() !== "")
            question.set({
              title: ui.summaryTitle,
              body: ui.summaryOffer,
              yes: ui.summaryYes,
              no: ui.summaryNo,
              session: client.get().activeSessionId,
              accept: () => void summarizeLeft(),
            });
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
      async function open(id: string): Promise<boolean> {
        const known = (await control.library?.list())?.find((session) => session.id === id);
        if (known === undefined || id === client.get().activeSessionId) return false;
        const result = await resumeSession(control, client, known);
        if (!result.ok) fail(result.reason);
        return result.ok;
      }

      /** Moves to another session of `group`; the branch left behind is offered as a summary when the setting asks. */
      async function go(id: string, group: BranchGroup): Promise<ActionResult> {
        const from = client.get().activeSessionId ?? "";
        const point = pointMessage(client.get(), group, from);
        if (!(await open(id))) return { ok: false, reason: id };
        void refreshGroups();
        const ui = words();
        left = point === undefined ? undefined : { sessionId: from, messageId: point };
        if (left === undefined || ui.summarizeOnSwitch === "never") return { ok: true };
        if (ui.summarizeOnSwitch === "always") return await summarizeLeft();
        if (ui.summaryOffer.trim() !== "")
          question.set({
            title: ui.summaryTitle,
            body: ui.summaryOffer,
            yes: ui.summaryYes,
            no: ui.summaryNo,
            session: client.get().activeSessionId,
            accept: () => void summarizeLeft(),
          });
        return { ok: true };
      }

      async function moveBranch(offset: 1 | -1): Promise<ActionResult> {
        const ui = words();
        const here = client.get().activeSessionId ?? "";
        await refreshGroups();
        const place = currentBranch(groups.get(), here);
        if (place === undefined) {
          postNotice(client, ui.branchNone);
          return { ok: false, reason: ui.branchNone };
        }
        return go(offset === 1 ? place.next : place.previous, place.group);
      }
      async function tree(): Promise<ActionResult> {
        const ui = words();
        const activeId = client.get().activeSessionId ?? "";
        const [sessions, links] = await Promise.all([
          control.library?.list() ?? Promise.resolve([]),
          control.fork?.links() ?? Promise.resolve([]),
        ]);
        const rows = filterFamily(
          sessionFamily(sessions, links, activeId),
          activeId,
          ui.treeFilter,
        );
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
          choose: (id) => void open(id).then(refreshGroups),
        });
        return { ok: true };
      }

      slots.declare("message.branch", (props: BranchProps) => (
        <BranchSwitch
          client={client}
          groups={groups}
          go={(id, group) => void go(id, group)}
          {...props}
        />
      ));
      void refreshGroups();
      let shown = client.get().activeSessionId;
      const unwatch = client.subscribe(() => {
        if (client.get().activeSessionId === shown) return;
        shown = client.get().activeSessionId;
        void refreshGroups();
      });

      const registration = slots.register({
        slot: "palette",
        owner: "fork",
        op: { kind: "add" },
        render: () => (
          <>
            <Chooser sheet={sheet} />
            <QuestionSheet question={question} />
          </>
        ),
      });
      const undo = [
        closeOnSessionChange(question, client),
        unwatch,
        actions.provide({
          id: SESSION_BRANCH_PREVIOUS,
          title: "Previous branch",
          run: () => moveBranch(-1),
        }),
        actions.provide({
          id: SESSION_BRANCH_NEXT,
          title: "Next branch",
          run: () => moveBranch(1),
        }),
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
        actions.provide({
          id: SESSION_FORK_SUMMARY,
          title: "Summarize the branch left behind",
          run: summarizeLeft,
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        if (registration.ok) registration.registration.dispose();
        sheet.set(undefined);
        question.set(undefined);
      };
    },
  };
}
