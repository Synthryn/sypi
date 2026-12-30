import { testIdKey } from "../../ui/test-id.ts";
import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, type DirectHandle } from "@synthryn/sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { show } from "../settings/model.ts";
import type { ProfilesPage } from "./page.ts";
import type { ProfileStore } from "./store.ts";
import { Button, IconButton } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Refocus } from "../../ui/page-focus.ts";
import { gap, gapY, px } from "../../ui/space.ts";
import { Tabs } from "./tabs.tsx";
import { fill } from "../../text/template.ts";
import { fieldInk } from "../../ui/text-box.tsx";

interface KeyEvent {
  readonly key: string;
  readonly shortcutKey?: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** The full-screen Profiles page: the profiles with their chains, and the selected one's settings. */
export function ProfilesView({
  page,
  store,
  onRuntime,
}: {
  readonly page: ProfilesPage;
  readonly store: ProfileStore;
  /** Go back to the runtime's profiles. */
  readonly onRuntime: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profiles;
  // A short window keeps its rows for the content, not for the air between the blocks.
  const { tight } = useMetrics();
  const air = gapY(tight ? 0 : 1);
  const state = useStore(page.state, (s) => s);
  const field = useRef<DirectHandle>(null);
  const creating = state.creating !== undefined;
  useEffect(() => field.current?.focus(), [creating]);
  const active = page.active();
  const rows = page.rows();
  const label = (name: string): string => (name === "" ? text.none : name);
  const chainOf = (name: string): string =>
    name === "" ? text.none : store.chain(name).join(text.chainSeparator);

  const onKeyDown = (event: KeyEvent): void => {
    const plain = event.modifiers.length === 0;
    // The US letter of the pressed key where the layout types another script.
    const letter = event.shortcutKey ?? event.key;
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "Escape") {
      consume();
      if (creating) page.cancelCreate();
      else page.close();
    } else if (event.key === "Enter") {
      consume();
      if (creating) page.confirmCreate();
      else page.switchTo();
    } else if (creating || !plain) return;
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      consume();
      page.move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Tab") {
      consume();
      page.toggleFocus();
    } else if (letter === "n") {
      consume();
      page.startCreate();
    } else if (letter === "f" || letter === "z" || letter === "d") {
      consume();
      page.link(
        { f: "follow", z: "freeze", d: "detach" }[letter] as "follow" | "freeze" | "detach",
      );
    } else if (letter === "v") {
      consume();
      onRuntime();
    } else if (letter === "k") {
      consume();
      page.link("freeze");
    } else if (letter === "t") {
      consume();
      page.link("follow");
    }
  };

  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        className={`flex flex-col ${air} flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}
      >
        <div className={`flex flex-row ${gap(1)} ${px(2)} ${tight ? "" : "pt-row-1"}`}>
          <Tabs current="client" onSelect={(tab) => tab === "runtime" && onRuntime()} />
        </div>
        <div className={`flex flex-row items-center ${gap(1)} ${px(2)}`}>
          <span className={`${theme.typography.title} ${theme.typography.strong}`}>
            {text.title}
          </span>
          <span className="text-primary">{theme.icons.prompt}</span>
          <div className="flex-1" style={{ height: "1rem" }}>
            <TextArea
              data-testid={"profiles-name"}
              key={creating ? "name" : "keys"}
              ref={field}
              autoFocus
              className={() => `h-full w-full ${fieldInk(state.creating ?? "")}`}
              placeholder={creating ? text.namePlaceholder : ""}
              value={state.creating ?? ""}
              onChange={(value) => creating && page.setName(value)}
              onKeyDown={onKeyDown}
            />
          </div>
        </div>
        {!creating && <span className={`${px(2)} text-subtle break-words`}>{text.hints}</span>}
        {creating && (
          <span className={`${px(2)} text-subtle`}>
            {state.selected === ""
              ? text.newLabel
              : fill(text.inheritsLabel, { parent: state.selected })}
          </span>
        )}
        <div className={`flex flex-col ${px(2)}`}>
          {page.names().map((name) => (
            <ListRow
              key={name}
              plain="inset"
              title={label(name)}
              testId={`profiles-row-${testIdKey(name)}`}
              selected={name === state.selected}
              reveal={false}
              tabStop={false}
              onPress={() => {
                page.state.set((s) => ({ ...s, selected: name, row: 0 }));
                field.current?.focus();
              }}
            >
              <span className="text-primary">
                {name === state.selected && state.focus === "profiles" ? theme.icons.prompt : " "}
              </span>
              <span className={`${theme.typography.strong} text-ink`}>{label(name)}</span>
              <span className="text-subtle flex-1 min-w-0 truncate">
                {name === "" ? "" : chainOf(name)}
              </span>
              {name === active && <span className="text-success">{text.activeMark}</span>}
            </ListRow>
          ))}
        </div>
        <div className={`flex flex-col flex-1 min-h-0 ${px(2)}`}>
          {rows.length === 0 && <span className="text-subtle">{text.noRows}</span>}
          {rows.map((row, index) => (
            <div key={row.id} className="flex flex-col">
              <ListRow
                plain="inset"
                title={row.id}
                testId={`profiles-item-${row.id}`}
                selected={state.focus === "rows" && index === state.row}
                tabStop={false}
                onPress={() => {
                  page.state.set((s) => ({ ...s, focus: "rows", row: index }));
                  field.current?.focus();
                }}
              >
                <span className="text-ink">{row.id}</span>
                <span className="text-ink flex-1 min-w-0 truncate">{show(row.value)}</span>
                <span className={row.conflict === undefined ? "text-subtle" : "text-warning"}>
                  {text[row.link]}
                </span>
              </ListRow>
              {row.conflict !== undefined && (
                <div className={`flex flex-row ${gap(1)} pl-col-2`}>
                  <span className="text-warning flex-1">
                    {fill(text.conflict, {
                      parent: show(row.conflict.parent),
                      frozen: show(row.conflict.frozen),
                    })}
                  </span>
                  <Button
                    size="compact"
                    label={text.keepLabel}
                    onPress={() => {
                      page.link("freeze");
                      field.current?.focus();
                    }}
                  />
                  <Button
                    size="compact"
                    label={text.takeLabel}
                    onPress={() => {
                      page.link("follow");
                      field.current?.focus();
                    }}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
        <div className={`flex flex-row flex-wrap items-center gap-x-col-1 ${px(2)}`}>
          <span className="flex-1 text-subtle">{state.notice ?? ""}</span>
          <Button
            variant="primary"
            label={text.switchLabel}
            onPress={() => {
              page.switchTo();
              field.current?.focus();
            }}
          />
          <Button
            size="compact"
            label={text.newLabel}
            onPress={() => {
              page.startCreate();
              field.current?.focus();
            }}
          />
          <IconButton
            icon="close"
            variant="quiet"
            label={text.closeLabel}
            onPress={() => page.close()}
          />
        </div>
      </div>
    </Refocus.Provider>
  );
}
