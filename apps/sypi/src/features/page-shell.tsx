import { useCallback, useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { TextArea, type DirectHandle } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "../ui/button.tsx";
import { useMetrics } from "../ui/metrics.ts";
import { px } from "../ui/space.ts";
import { HintLine } from "./hint-line.tsx";
import { Refocus } from "../ui/page-focus.ts";
import { KeyCatcher, type CaughtKey } from "./key-catcher.tsx";

export interface PageKey {
  readonly key: string;
  readonly shortcutKey?: string;
  readonly modifiers: readonly string[];
}

/**
 * Breaks `text` into rows of at most `width` characters, keeping its own line breaks. Rows break
 * at spaces; a word longer than a row is cut.
 */
export function wrapRows(text: string, width: number): string[] {
  const size = Math.max(1, width);
  return text.split("\n").flatMap((line) => {
    const rows: string[] = [];
    let row = "";
    for (const word of line.split(" ")) {
      const chars = Array.from(word);
      const joined = row === "" ? word : `${row} ${word}`;
      if (Array.from(joined).length <= size) {
        row = joined;
        continue;
      }
      if (row !== "") rows.push(row);
      let rest = chars;
      while (rest.length > size) {
        rows.push(rest.slice(0, size).join(""));
        rest = rest.slice(size);
      }
      row = rest.join("");
    }
    rows.push(row);
    return rows;
  });
}

/** A line of a page's header: text and the colour class it is drawn in. */
export interface HeaderLine {
  readonly text: string;
  readonly tone: string;
}

/** The header lines broken to `width`, so the rows they use are known before the body is sized. */
export function headerRows(lines: readonly HeaderLine[], width: number): HeaderLine[] {
  return lines.flatMap((line) => wrapRows(line.text, width).map((text) => ({ ...line, text })));
}

export function HeaderRows({ rows }: { readonly rows: readonly HeaderLine[] }): ReactElement {
  return (
    <>
      {rows.map((row, at) => (
        <span key={`${at}:${row.text}`} className={`px-2 ${row.tone}`}>
          {row.text}
        </span>
      ))}
    </>
  );
}

/** Rows the shell keeps around a full-screen page: its header and its status line. */
export const SHELL_ROWS = 2;

export interface PageShellProps {
  readonly title: string;
  readonly hints: string;
  /** A line under the body in the danger colour, e.g. a refusal. */
  readonly notice?: string | undefined;
  /** Returns true when it used the key; the key is then kept from the field. */
  readonly onKey: (event: PageKey) => boolean;
  /** An editable value (a number being typed); without it the field stays empty. */
  readonly field?: { readonly value: string; readonly onChange: (value: string) => void };
  /** Text before the field, e.g. what is being edited. */
  readonly prompt?: string | undefined;
  /** A painted button at the end of the title row, for pointer users. */
  readonly close?: { readonly label: string; readonly run: () => void };
  readonly children: ReactNode;
}

/**
 * Chrome shared by the full-screen read-only pages: a title row whose field takes the composer's
 * focus (so keys reach the page), the body, a notice and the key hints.
 */
export function PageShell(props: PageShellProps): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const { page } = useMetrics();
  const field = useRef<DirectHandle>(null);
  const editing = props.field !== undefined;
  // The page replaced the composer: the field takes its focus, again after a mode switch.
  useEffect(() => field.current?.focus(), [editing]);
  const onKey = (event: CaughtKey): void => {
    if (!props.onKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  // Stable, so memoized rows that read it are not redrawn with every render of the page.
  const refocus = useCallback(() => field.current?.focus(), []);
  return (
    <Refocus.Provider value={refocus}>
      <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
        <div className={`flex flex-row items-center ${px(page)} ${gap}`}>
          <span className={`${theme.typography.body} ${theme.typography.strong} text-ink`}>
            {props.title}
          </span>
          {props.prompt !== undefined && <span className="text-primary">{props.prompt}</span>}
          <div className="flex-1" style={{ height: "1rem" }}>
            {props.field === undefined ? (
              <KeyCatcher
                testId="page-keys"
                label={props.title}
                catcherRef={field}
                onKeyDown={onKey}
              />
            ) : (
              <TextArea
                data-testid="page-keys"
                ref={field}
                className={() => "h-full w-full text-ink"}
                value={props.field.value}
                onChange={props.field.onChange}
                onKeyDown={onKey}
              />
            )}
          </div>
          {props.close !== undefined && props.close.label !== "" && (
            <IconButton
              icon="close"
              variant="quiet"
              size="compact"
              tabStop={false}
              label={props.close.label}
              onPress={props.close.run}
            />
          )}
        </div>
        <div className="flex flex-col flex-1 min-h-0">{props.children}</div>
        {props.notice !== undefined && (
          <span className={`${px(page)} text-danger`}>{props.notice}</span>
        )}
        <div className={`flex flex-col ${px(page)}`}>
          <HintLine hints={props.hints} align="text-left" />
        </div>
      </div>
    </Refocus.Provider>
  );
}
