import { useState, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import type { Tabs } from "./controller.ts";
import type { Tab } from "./model.ts";

/** What the compact bar draws for one tab: its title, its marker glyph and the colour class of that marker. */
export interface TabLine {
  readonly tab: Tab;
  readonly title: string;
  readonly glyph: string;
  readonly tone: string;
}

/**
 * The tab strip of a narrow window: the shown tab as one chip (tap it, or the list icon, for every
 * tab), its close icon and a new-tab icon. The keys that switch, move and close tabs work as usual.
 */
export function CompactTabs({
  tabs,
  lines,
  shown,
}: {
  readonly tabs: Tabs;
  readonly lines: readonly TabLine[];
  readonly shown: string | undefined;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const settings = config.sessionTabs;
  const [open, setOpen] = useState(false);
  const current = lines.find((line) => line.tab.id === shown) ?? lines[0];
  const { radius } = theme;
  return (
    <div className="flex flex-row items-center px-2 gap-1 bg-canvas">
      <button
        tabIndex={-1}
        aria-label={settings.menuLabel}
        className={`flex flex-row flex-1 min-w-0 items-center min-h-[3rem] px-2 bg-raised ${radius.control} ${theme.typography.strong} text-ink`}
        onClick={() => setOpen(true)}
      >
        <span className={current?.tone ?? ""}>{`${current?.glyph ?? " "} `}</span>
        <span className="truncate">{current?.title ?? ""}</span>
        <span className="flex-1" />
        <span className={`shrink-0 ${theme.typography.footnote}`}>{`${lines.length}`}</span>
      </button>
      {settings.showClose && current !== undefined && (
        <IconButton
          icon="close"
          variant="quiet"
          tabStop={false}
          label={settings.closeLabel}
          onPress={() => void tabs.close(current.tab.id)}
        />
      )}
      <IconButton
        icon="menu"
        variant="quiet"
        tabStop={false}
        label={settings.menuLabel}
        onPress={() => setOpen(true)}
      />
      {settings.showNew && (
        <IconButton
          icon="plus"
          variant="quiet"
          tabStop={false}
          label={settings.newLabel}
          onPress={() => void tabs.create()}
        />
      )}
      {open && (
        <ModalSheet
          label={settings.menuLabel}
          title={settings.menuLabel}
          onClose={() => setOpen(false)}
          width={50}
          footer={
            settings.showNew ? (
              <Button
                icon="plus"
                iconOnly={false}
                variant="secondary"
                label={settings.newLabel}
                onPress={() => {
                  setOpen(false);
                  void tabs.create();
                }}
              />
            ) : undefined
          }
        >
          <div className="flex flex-col">
            {lines.map((line) => (
              <div key={line.tab.id} className="flex flex-row items-center gap-1">
                <div className="flex flex-col flex-1 min-w-0">
                  <ListRow
                    leading={<span className={line.tone}>{line.glyph}</span>}
                    title={line.title}
                    selected={line.tab.id === shown}
                    tabStop={false}
                    onPress={() => {
                      setOpen(false);
                      void tabs.switchTo(line.tab.id);
                    }}
                  />
                </div>
                {settings.showClose && (
                  <IconButton
                    icon="close"
                    variant="quiet"
                    tabStop={false}
                    label={`${settings.closeLabel} ${line.title}`}
                    onPress={() => void tabs.close(line.tab.id)}
                  />
                )}
              </div>
            ))}
          </div>
        </ModalSheet>
      )}
    </div>
  );
}
