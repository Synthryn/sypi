import type { LibraryConfig } from "../../config/domains/library.ts";
import type { PackConfig } from "../../config/domains/storage.ts";
import type { LibraryControl } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import type { LibraryState } from "./types.ts";

export function createPacking(deps: {
  readonly state: Store<LibraryState>;
  readonly config: () => LibraryConfig;
  readonly control: () => LibraryControl | undefined;
  readonly pack: () => PackConfig;
  /** Lists again, so a new session shows. */
  readonly refresh: () => Promise<void>;
}): { packSelected: () => Promise<void>; importFile: (path: string) => Promise<void> } {
  return {
    /** Copies a session file of another tool into a new session; the file is only read. */
    async importFile(path) {
      const ui = deps.config();
      const notice = (text: string): void =>
        deps.state.set((s) => ({ ...s, importing: undefined, notice: text }));
      const pack = deps.control()?.pack;
      if (pack === undefined) return notice(ui.importUnavailable);
      const target = path.trim();
      if (target === "") return deps.state.set((s) => ({ ...s, importing: undefined }));
      const result = await pack.importHistory(target, deps.pack());
      if (!result.ok) return notice(fill(ui.importFailed, { reason: result.reason }));
      await deps.refresh();
      const done = fill(ui.importDone, { messages: result.value.messages });
      deps.state.set((s) => ({ ...s, importing: undefined, notice: done, succeeded: done }));
    },
    async packSelected() {
      const ui = deps.config();
      const { sessions, selected } = deps.state.get();
      const session = sessions.find((one) => one.id === selected);
      if (session === undefined) return;
      const notice = (text: string): void => deps.state.set((s) => ({ ...s, notice: text }));
      const pack = deps.control()?.pack;
      if (pack === undefined) return notice(ui.packUnavailable);
      const result = await pack.pack(
        session.id,
        `sypi-session-${session.id.slice(0, 8)}.tar`,
        deps.pack(),
      );
      if (!result.ok) return notice(fill(ui.packFailed, { reason: result.reason }));
      const done = fill(ui.packDone, {
        path: result.value.path,
        messages: result.value.messages,
        files: result.value.files,
      });
      deps.state.set((s) => ({ ...s, notice: done, succeeded: done }));
    },
  };
}
