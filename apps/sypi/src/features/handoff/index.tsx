import { relative } from "node:path";
import type { ActionResult } from "../../actions/registry.ts";
import type { RuntimeControl, SideOutcome } from "../../runtime/control.ts";
import { postNotice } from "../../state/notice.ts";
import { createStore } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { excerpt } from "../fork/model.ts";
import { saveCode } from "../context-menu/save-file.ts";
import type { HandoffConfig } from "../../config/domains/handoff.ts";
import {
  handoffRequest,
  localBrief,
  LOCAL_BRIEF_ROLE,
  seedMessage,
  SESSION_HANDOFF,
} from "./model.ts";
import { HandoffView, type HandoffSheet } from "./view.tsx";
import { fill } from "../../text/template.ts";

/**
 * `/handoff [focus]`: the runtime's model writes a short summary of this session (goal, decisions,
 * files, open to-dos, next steps), the person reads and edits it in a sheet, and Start opens a
 * fresh session in the same workspace and profile whose first message is that summary. The
 * original session is untouched and the library shows the new one as handed off from it.
 */
export function handoffFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "handoff",
    install({ slots, actions, client, config, app }) {
      const { control } = deps;
      const sheet = createStore<HandoffSheet | undefined>(undefined);
      let counter = 0;
      const words = () => config.get().handoff;
      const fail = (reason: string): ActionResult => {
        postNotice(client, fill(words().failed, { reason }));
        return { ok: false, reason };
      };

      const titleOf = (): string => {
        const id = client.get().activeSessionId ?? "";
        return client.get().entities.sessions[id]?.title || config.get().library.untitled;
      };

      async function begin(focus: string): Promise<ActionResult> {
        const ui = words();
        const handoff = control.handoff;
        if (handoff === undefined) return fail(ui.unavailable);
        if (sheet.get() !== undefined) return { ok: true };
        const sessionId = client.get().activeSessionId ?? "";
        const nothing = (): ActionResult => {
          postNotice(client, ui.empty);
          return { ok: false, reason: ui.empty };
        };
        const nextAskId = (): string => `handoff-${(counter += 1)}`;
        if (ui.modelRole === LOCAL_BRIEF_ROLE) {
          const brief = localBrief(client.get(), sessionId, ui, focus);
          if (brief === undefined) return nothing();
          sheet.set({ phase: "ready", askId: nextAskId(), text: brief, reason: "" });
          return { ok: true };
        }
        const request = handoffRequest(client.get(), sessionId, ui, focus);
        if (request === undefined) return nothing();
        const askId = nextAskId();
        sheet.set({ phase: "generating", askId, text: "", reason: "" });
        const summary = handoff.summarize(askId, { ...request, role: ui.modelRole });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<SideOutcome>((resolve) => {
          if (ui.timeoutSeconds === 0) return;
          timer = setTimeout(() => {
            void control.side?.cancel(askId);
            resolve({
              status: "failed",
              reason: fill(ui.timedOut, { seconds: String(ui.timeoutSeconds) }),
            });
          }, ui.timeoutSeconds * 1000);
        });
        const outcome = await Promise.race([summary, limit]).finally(() => clearTimeout(timer));
        const open = sheet.get();
        if (open?.askId !== askId) return { ok: true };
        if (outcome.status === "answered")
          sheet.set({ ...open, phase: "ready", text: outcome.text });
        else if (outcome.status === "failed")
          sheet.set({ ...open, phase: "failed", reason: outcome.reason });
        else sheet.set(undefined);
        return { ok: true };
      }

      /** The reviewed summary as a new Markdown file in the workspace folder; a failure is only reported. */
      async function saveSummary(
        directory: string,
        text: string,
        ui: HandoffConfig,
      ): Promise<void> {
        const workspace = app.get().runtime?.workspace ?? process.cwd();
        const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
        try {
          const saved = await saveCode(
            workspace,
            `${directory.replace(/\/+$/u, "")}/handoff-${stamp}.md`,
            text,
            false,
          );
          postNotice(
            client,
            saved.ok
              ? fill(ui.saved, { path: relative(workspace, saved.path) })
              : fill(ui.saveFailed, { reason: saved.reason }),
          );
        } catch (error) {
          postNotice(
            client,
            fill(ui.saveFailed, { reason: error instanceof Error ? error.message : String(error) }),
          );
        }
      }

      async function start(): Promise<void> {
        const open = sheet.get();
        const handoff = control.handoff;
        if (open === undefined || open.phase !== "ready" || handoff === undefined) return;
        if (open.text.trim() === "") return;
        const ui = words();
        const title = titleOf();
        sheet.set({ ...open, phase: "starting" });
        const name = fill(ui.nameTemplate, { title });
        const result = await handoff.start({
          excerpt: excerpt(title, config.get().fork.excerptChars),
        });
        if (!result.ok) {
          sheet.set({ ...open, phase: "failed", reason: result.reason });
          return;
        }
        sheet.set(undefined);
        if (ui.saveToDisk) await saveSummary(ui.directory, open.text, ui);
        client.switchSession(result.sessionId);
        postNotice(client, fill(ui.notice, { title }));
        const sent = await control.send(seedMessage(ui, open.text));
        if (!sent.ok) {
          fail(sent.reason);
          return;
        }
        // A session is listed once it has a message, so it is named now.
        const listed = (await control.library?.list())?.find(
          (item) => item.id === result.sessionId,
        );
        if (listed !== undefined) await control.library?.update(listed, { title: name });
      }

      function close(): void {
        const open = sheet.get();
        if (open?.phase === "generating") void control.side?.cancel(open.askId);
        // A new session already being made finishes; only the sheet goes.
        if (open?.phase !== "starting") sheet.set(undefined);
      }

      const registration = slots.register({
        slot: "palette",
        owner: "handoff",
        op: { kind: "add" },
        render: () => (
          <HandoffView
            sheet={sheet}
            onChange={(text) => {
              const open = sheet.get();
              if (open?.phase === "ready") sheet.set({ ...open, text });
            }}
            onStart={() => void start()}
            onClose={close}
          />
        ),
      });
      const undo = actions.provide({
        id: SESSION_HANDOFF,
        title: "Hand off to a fresh session",
        slash: ["handoff"],
        run: (argument) => begin(argument?.trim() ?? ""),
      });
      return () => {
        undo();
        if (registration.ok) registration.registration.dispose();
        close();
      };
    },
  };
}
