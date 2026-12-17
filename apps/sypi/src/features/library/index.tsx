import type { ComponentProps, ReactElement } from "react";
import type { ActionResult } from "../../actions/registry.ts";
import type { ControlResult, LibrarySession, RuntimeControl } from "../../runtime/control.ts";
import { listingOpen } from "./open-session.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { recordedEvents } from "../../runtime/recorded.ts";
import { postNotice } from "../../state/notice.ts";
import type { SwitchingConfig } from "../../config/domains/switching.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import type { SavedItem } from "./recorded.ts";
import { titleSession, watchTitles } from "./model-title.ts";
import { createPacking } from "./pack.ts";
import { createLibrary } from "./state.ts";
import { LibraryView } from "./view.tsx";
import { ZenLibraryView } from "./zen.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { fill } from "../../text/template.ts";

/** The declared action behind `/resume` and its key. */
export const LIBRARY_OPEN = "session.switch";
/** The declared action behind `/new` and its key. */
export const SESSION_NEW = "session.new";
/** Zen lists the sessions plainly; Full and Minimal share the full page. */
function ModeView(
  props: ComponentProps<typeof ZenLibraryView> & ComponentProps<typeof LibraryView>,
): ReactElement {
  return useUiMode() === "zen" ? <ZenLibraryView {...props} /> : <LibraryView {...props} />;
}

/** The declared action behind `/rename`. */
export const SESSION_RENAME = "session.rename";
/** Continues the session named by its argument (a session id); the palette's session entries run it. */
export const SESSION_RESUME = "session.resume";

/**
 * Makes `target` the session the composer continues and the transcript shows. A runtime that cannot
 * switch sessions leaves the view on the stored transcript, as before.
 */
export async function resumeSession(
  control: RuntimeControl,
  client: ClientStore,
  target: Pick<LibrarySession, "id" | "title">,
): Promise<ActionResult> {
  const resume = control.library?.resume;
  if (resume === undefined) {
    client.switchSession(target.id);
    return { ok: true };
  }
  const result = await resume(target);
  if (!result.ok) return result;
  client.switchSession(result.sessionId);
  return { ok: true };
}

/** The stored view of one admission is a client session of its own: `<session>#<admission>`. */
export const admissionViewId = (item: Pick<SavedItem, "sessionId" | "submissionId">): string =>
  `${item.sessionId}#${item.submissionId}`;

/**
 * Shows one saved admission's stored messages as a read-only transcript. Reading it again later
 * shows what was loaded; nothing is replayed and the runtime keeps serving the session it served.
 */
export async function showAdmission(
  control: RuntimeControl,
  client: ClientStore,
  item: SavedItem,
  title: string,
): Promise<ControlResult> {
  const viewId = admissionViewId(item);
  if ((client.get().entities.sessions[viewId]?.messageIds.length ?? 0) === 0) {
    const stored = await control.library?.recorded?.messages(item.sessionId, item.submissionId);
    if (stored === undefined)
      return { ok: false, reason: "this runtime cannot read saved admissions" };
    if (!stored.ok) return stored;
    client.push(...recordedEvents(viewId, `${title} #${item.sequence}`, stored.messages));
    client.flush();
  }
  client.switchSession(viewId);
  return { ok: true };
}

/**
 * The full-screen session library over the runtime's session catalogue, plus the actions that
 * switch sessions (`/new`, and the palette's session entries). It needs the runtime control, so it
 * is built per client like the features that talk to the runtime.
 */
export function libraryFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "library",
    install({ slots, actions, client, config }) {
      const { control } = deps;
      const openSession = (): LibrarySession | undefined => {
        const { activeSessionId: id, entities } = client.get();
        const open = id === undefined ? undefined : entities.sessions[id];
        if (open === undefined) return undefined;
        return {
          id: open.id,
          title: open.title.trim() === "" ? config.get().library.newTitle : open.title,
          pinned: false,
          archived: false,
          profileId: null,
          sequence: String(Number.MAX_SAFE_INTEGER),
          revision: "0",
          updatedAt: Date.now(),
          recovery: "pending",
          messages: open.messageIds.length,
        };
      };
      const words = (): SwitchingConfig => config.get().switching;
      const library = createLibrary({
        control: () => listingOpen(control.library, openSession),
        forks: () => control.fork?.links() ?? Promise.resolve([]),
        nest: () => config.get().fork.nest,
        active: () => client.get().activeSessionId,
        config: () => config.get().library,
        onOpen: (session) => resumeSession(control, client, session),
        onShow: (item, title) => showAdmission(control, client, item, title),
      });
      const { packSelected } = createPacking({
        state: library.state,
        config: () => config.get().library,
        control: () => control.library,
        pack: () => config.get().pack,
      });
      const unbind = bindPage(
        slots,
        "library",
        library.state,
        () => (
          <ModeView
            library={library}
            onPack={packSelected}
            client={client}
            onNew={() => void Promise.resolve(actions.run(SESSION_NEW)).then(() => library.close())}
          />
        ),
        () => library.close(),
      );
      const fail = (template: string, reason: string): ActionResult => {
        postNotice(client, fill(template, { reason }));
        return { ok: false, reason };
      };
      const rename = async (name: string | undefined): Promise<ActionResult> => {
        const ui = config.get().library;
        const id = client.get().activeSessionId;
        const failed = (reason: string): ActionResult => {
          postNotice(client, fill(ui.renameFailed, { reason }));
          return { ok: false, reason };
        };
        if (control.library === undefined) return failed("this runtime has no session library");
        const nothing = (): ActionResult => {
          postNotice(client, ui.renameNothing);
          return { ok: false, reason: ui.renameNothing };
        };
        if (id === undefined) return nothing();
        try {
          const title =
            name === undefined
              ? await titleSession(
                  {
                    client,
                    control: () => control,
                    config: () => config.get().library,
                    localRoles: () => config.get().modelRoles.localRoles,
                  },
                  id,
                  ui.titles === "model" ? "model" : "local",
                  true,
                )
              : await (async () => {
                  const session = (await control.library?.list())?.find((item) => item.id === id);
                  if (session === undefined) return undefined;
                  const result = await control.library?.update(session, { title: name });
                  if (result !== undefined && !result.ok) throw new Error(result.reason);
                  return name;
                })();
          if (title === undefined) return nothing();
          postNotice(client, fill(ui.renamed, { title }));
          return { ok: true };
        } catch (error) {
          return failed(error instanceof Error ? error.message : String(error));
        }
      };
      const undo = [
        actions.provide({
          id: SESSION_RENAME,
          run: (argument) => {
            const name = argument?.trim() ?? "";
            return rename(name === "" ? undefined : name);
          },
        }),
        actions.provide({ id: LIBRARY_OPEN, run: () => library.open() }),
        actions.provide({
          id: SESSION_NEW,
          async run() {
            if (control.newSession === undefined) {
              return fail(words().newFailed, "this runtime cannot start another session");
            }
            const result = await control.newSession();
            if (!result.ok) return fail(words().newFailed, result.reason);
            client.switchSession(result.sessionId);
            return { ok: true };
          },
        }),
        actions.provide({
          id: SESSION_RESUME,
          title: "Continue session",
          palette: false,
          async run(id) {
            const known = id === undefined ? undefined : client.get().entities.sessions[id];
            if (id === undefined) return { ok: false, reason: "name the session to continue" };
            const result = await resumeSession(control, client, {
              id,
              title: known?.title ?? null,
            });
            return result.ok ? result : fail(words().resumeFailed, result.reason);
          },
        }),
      ];
      const unwatch = watchTitles({
        client,
        control: () => control,
        config: () => config.get().library,
        localRoles: () => config.get().modelRoles.localRoles,
      });
      return () => {
        for (const step of undo.toReversed()) step();
        unwatch();
        unbind();
      };
    },
  };
}
