import { testIdKey } from "../../ui/test-id.ts";
import { Capped } from "../../ui/rounded.tsx";
import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, type DirectHandle } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { show } from "../settings/model.ts";
import type { ProfilesPage } from "./page.ts";
import type { ProfileStore } from "./store.ts";
import { Button, IconButton } from "../../ui/button.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { Tabs } from "./tabs.tsx";
import { fill } from "../../text/template.ts";
import { fieldInk } from "../../ui/text-box.tsx";

interface KeyEvent {
  readonly key: string;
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
    } else if (event.key === "n") {
      consume();
      page.startCreate();
    } else if (event.key === "f" || event.key === "z" || event.key === "d") {
      consume();
      page.link(
        { f: "follow", z: "freeze", d: "detach" }[event.key] as "follow" | "freeze" | "detach",
      );
    } else if (event.key === "v") {
      consume();
      onRuntime();
    } else if (event.key === "k") {
      consume();
      page.link("freeze");
    } else if (event.key === "t") {
      consume();
      page.link("follow");
    }
  };

  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
        <div className="flex flex-row gap-2 px-4">
          <Tabs current="client" onSelect={(tab) => tab === "runtime" && onRuntime()} />
        </div>
        <div className="flex flex-row items-center gap-2 px-4">
          <span className={`${theme.typography.title} ${theme.typography.strong}`}>
            {text.title}
          </span>
          <span className="text-accent">{theme.icons.prompt}</span>
          <div className="flex-1" style={{ height: "1rem" }}>
            <TextArea
              data-testid={"profiles-name"}
              key={creating ? "name" : "keys"}
              ref={field}
              autoFocus
              className={`h-full w-full ${fieldInk(state.creating ?? "")}`}
              placeholder={creating ? text.namePlaceholder : ""}
              value={state.creating ?? ""}
              onChange={(value) => creating && page.setName(value)}
              onKeyDown={onKeyDown}
            />
          </div>
        </div>
        {!creating && <span className="px-4 text-subtle break-words">{text.hints}</span>}
        {creating && (
          <span className="px-4 text-subtle">
            {state.selected === ""
              ? text.newLabel
              : fill(text.inheritsLabel, { parent: state.selected })}
          </span>
        )}
        <div className="flex flex-col px-4">
          {page.names().map((name) => (
            <Capped
              key={name}
              data-testid={`profiles-row-${testIdKey(name)}`}
              fill={name === state.selected ? "bg-selected" : ""}
              radius="rounded-row"
              pad="px-2"
              capPad="px-0"
              className="flex flex-row gap-2"
              onClick={() => page.state.set((s) => ({ ...s, selected: name, row: 0 }))}
            >
              <span className="text-accent">
                {name === state.selected && state.focus === "profiles" ? theme.icons.prompt : " "}
              </span>
              <span
                className={`${theme.typography.strong} ${name === state.selected ? "text-accent" : "text-ink"}`}
              >
                {label(name)}
              </span>
              <span className="text-subtle flex-1">{name === "" ? "" : chainOf(name)}</span>
              {name === active && <span className="text-success">{text.activeMark}</span>}
            </Capped>
          ))}
        </div>
        <div className="flex flex-col flex-1 min-h-0 px-4">
          {rows.length === 0 && <span className="text-subtle">{text.noRows}</span>}
          {rows.map((row, index) => {
            const selected = state.focus === "rows" && index === state.row;
            return (
              <div key={row.id} className="flex flex-col">
                <Capped
                  data-testid={`profiles-item-${row.id}`}
                  fill={selected ? "bg-selected" : ""}
                  radius="rounded-row"
                  pad="px-2"
                  capPad="px-0"
                  className="flex flex-row gap-2"
                  onClick={() => page.state.set((s) => ({ ...s, focus: "rows", row: index }))}
                >
                  <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
                  <span className="text-ink">{row.id}</span>
                  <span className="text-ink flex-1">{show(row.value)}</span>
                  <span className={row.conflict === undefined ? "text-subtle" : "text-warning"}>
                    {text[row.link]}
                  </span>
                </Capped>
                {row.conflict !== undefined && (
                  <div className="flex flex-row gap-2 pl-4">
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
            );
          })}
        </div>
        <div className="flex flex-row flex-wrap items-center gap-x-2 px-4">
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
