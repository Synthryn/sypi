import { relative } from "node:path";
import type { ReactElement } from "react";
import { Dialog, Modal, ModalOverlay } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { postNotice } from "../../state/notice.ts";
import { useStore, type Store } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Field, Row } from "../extensions/kit.tsx";
import { fill } from "../session-commands/model.ts";
import { Button } from "../ui.tsx";
import { saveCode } from "./save-file.ts";

/** The save-to-file sheet: the code, the name being typed, and what the last try said. */
export interface SaveSheet {
  readonly code: string;
  readonly name: string;
  /** The file the last try found in the way; pressing the button again replaces it. */
  readonly exists: string | undefined;
  readonly problem: string | undefined;
}

type Sheet = Store<SaveSheet | undefined>;

interface Deps {
  readonly sheet: Sheet;
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
}

/** Writes the file the sheet names. Nothing is written before the person presses Save. */
async function save(
  { sheet, client, app, actions }: Deps,
  text: Record<string, string>,
): Promise<void> {
  const current = sheet.get();
  if (current === undefined) return;
  const workspace = app.get().runtime?.workspace ?? process.cwd();
  try {
    const result = await saveCode(
      workspace,
      current.name,
      current.code,
      current.exists !== undefined,
    );
    if (result.ok) {
      sheet.set(undefined);
      const shown = relative(workspace, result.path);
      const saved = fill(text["saved"] ?? "", { path: shown });
      if (actions.get("toast.show") === undefined) postNotice(client, saved);
      else void actions.run("toast.show", saved);
    } else if (result.reason === "exists") {
      sheet.set({ ...current, exists: relative(workspace, result.path), problem: undefined });
    } else {
      sheet.set({ ...current, exists: undefined, problem: text["outside"] });
    }
  } catch (error) {
    sheet.set({
      ...current,
      exists: undefined,
      problem: error instanceof Error ? error.message : String(error),
    });
  }
}

export function SaveView(deps: Deps): ReactElement | null {
  const { sheet } = deps;
  const current = useStore(sheet, (value) => value);
  const { config, theme } = useEnvironment();
  if (current === undefined) return null;
  const ui = config.contextMenu;
  const close = (): void => sheet.set(undefined);
  const { gap } = theme.spacing[config.density];
  const run = (): void => void save(deps, { saved: ui.saved, outside: ui.saveOutside });
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && close()}>
      <Modal className={`w-[64ch] max-w-full bg-surface ${theme.radius.card}`}>
        <Dialog aria-label={ui.saveTitle} className={`flex flex-col px-3 py-1 ${gap}`}>
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {ui.saveTitle}
          </span>
          <div
            className="flex flex-row"
            onKeyDown={(event: { readonly key: string; stopPropagation(): void }) => {
              if (event.key !== "Enter") return;
              event.stopPropagation();
              run();
            }}
          >
            <Field
              autoFocus
              value={current.name}
              placeholder={ui.savePlaceholder}
              onChange={(name) =>
                sheet.set({ ...current, name, exists: undefined, problem: undefined })
              }
            />
          </div>
          {current.problem !== undefined && (
            <span className="text-danger break-words">{current.problem}</span>
          )}
          <Row>
            <Button kind={current.exists === undefined ? "primary" : "danger"} onClick={run}>
              {current.exists === undefined
                ? ui.saveConfirm
                : fill(ui.saveOverwrite, { path: current.exists })}
            </Button>
            <Button onClick={close}>{ui.saveCancel}</Button>
          </Row>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
