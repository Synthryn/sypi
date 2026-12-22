import { relative } from "node:path";
import type { SypiConfig } from "../../config/schema.ts";
import type { ReactElement } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { postNotice } from "../../state/notice.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Field } from "../extensions/kit.tsx";
import { Button } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { saveCode } from "./save-file.ts";
import { fill } from "../../text/template.ts";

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
  text: SypiConfig["contextMenu"],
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
      const saved = fill(text.saved, { path: shown });
      if (actions.get("toast.show") === undefined) postNotice(client, saved);
      else void actions.run("toast.show", saved);
    } else if (result.reason === "exists") {
      sheet.set({ ...current, exists: relative(workspace, result.path), problem: undefined });
    } else {
      sheet.set({ ...current, exists: undefined, problem: text.saveOutside });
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
  const { config } = useEnvironment();
  if (current === undefined) return null;
  const ui = config.contextMenu;
  const close = (): void => sheet.set(undefined);
  const run = (): void => void save(deps, ui);
  const overwrite = current.exists !== undefined;
  return (
    <ModalSheet
      label={ui.saveTitle}
      title={ui.saveTitle}
      onClose={close}
      width={64}
      footer={
        <>
          <Button label={ui.saveCancel} variant="cancel" iconOnly={false} onPress={close} />
          <Button
            label={
              overwrite ? fill(ui.saveOverwrite, { path: current.exists ?? "" }) : ui.saveConfirm
            }
            variant={overwrite ? "destructive" : "primary"}
            iconOnly={false}
            onPress={run}
          />
        </>
      }
    >
      <div
        className="flex flex-col gap-1"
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
        {current.problem !== undefined && (
          <span className="text-danger break-words">{current.problem}</span>
        )}
      </div>
    </ModalSheet>
  );
}
