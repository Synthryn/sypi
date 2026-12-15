import { basename } from "node:path";
import type { ReactElement } from "react";
import type { AppStore } from "../../state/app-state.ts";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { SectionHeader } from "../../ui/surfaces.tsx";
import { ListRow } from "../../ui/list.tsx";
import { gap } from "../../ui/space.ts";
import { ModalSheet } from "../modal-sheet.tsx";
import { shortPath } from "../projects/row.tsx";
import { fill } from "../../text/template.ts";

const NONE: readonly string[] = [];
const NO_WARNINGS: readonly { readonly path: string; readonly reason: string }[] = [];
const noop = (): void => undefined;

/** `/dirs`: the workspace's own directory and the ones added to it, each with a button that removes it. */
export function DirectoriesView({
  app,
  sheet,
  onRemove,
}: {
  readonly app: AppStore;
  readonly sheet: Store<boolean>;
  readonly onRemove: (path: string) => void;
}): ReactElement | null {
  const open = useStore(sheet, (value) => value);
  const added = useStore(app, (state) => state.directories ?? NONE);
  const warnings = useStore(app, (state) => state.directoryWarnings ?? NO_WARNINGS);
  const workspace = useStore(app, (state) => state.runtime?.workspace ?? "");
  const { config, theme } = useEnvironment();
  if (!open) return null;
  const ui = config.directories;
  const close = (): void => sheet.set(false);
  return (
    <ModalSheet
      label={ui.title}
      title={ui.title}
      onClose={close}
      width={80}
      footer={<Button label={ui.close} variant="quiet" iconOnly={false} onPress={close} />}
    >
      <div className="flex flex-col">
        <SectionHeader title={ui.workingHeading} />
        <ListRow
          icon="workspace"
          title={basename(workspace) || workspace}
          subtitle={`${ui.workspace} \u00b7 ${shortPath(workspace)}`}
          onPress={noop}
        />
        {added.length > 0 && <SectionHeader title={ui.addedHeading} />}
        {added.map((path) => {
          const broad = warnings.find((warning) => warning.path === path);
          return (
            <div key={path} className="flex flex-col">
              <div className={`flex flex-row items-center ${gap(0)}`}>
                <div className="flex flex-col flex-1 min-w-0">
                  <ListRow
                    icon="workspace"
                    title={basename(path) || path}
                    subtitle={shortPath(path)}
                    onPress={noop}
                  />
                </div>
                <IconButton
                  icon="trash"
                  variant="quiet"
                  tabStop={false}
                  label={`${ui.remove} ${path}`}
                  onPress={() => onRemove(path)}
                />
              </div>
              {broad && (
                <span className={`px-2 ${theme.typography.footnote}`}>
                  {fill(ui.warning, { reason: broad.reason })}
                </span>
              )}
            </div>
          );
        })}
        <span className={`px-2 pt-1 ${theme.typography.footnote}`}>
          {added.length === 0 ? ui.empty : ui.hint}
        </span>
      </div>
    </ModalSheet>
  );
}
