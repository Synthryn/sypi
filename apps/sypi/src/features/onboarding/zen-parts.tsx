import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactElement,
  type ReactNode,
} from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { Reveal } from "../../ui/index.ts";
import { wrapRows } from "../page-shell.tsx";
import type { KeyEvent } from "./card-keys.ts";

/** The widest the Zen flow draws, in cells. */
export const ZEN_COLS = 68;

/** The colour of a line of the Zen flow; `muted` and `subtle` are the two grey steps. */
export type ZenTone = "ink" | "muted" | "subtle" | "accent" | "success" | "warning" | "danger";

const TONE: Readonly<Record<ZenTone, string>> = {
  ink: "text-ink",
  muted: "text-subtle",
  subtle: "text-subtle-low",
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};
export const tone = (name: ZenTone): string => TONE[name];

/** Cells the Zen flow draws: the window less a margin, to at most 68. */
export function useZenCols(): number {
  return Math.min(ZEN_COLS, useRenderContext().viewport.columns - 2);
}

/** A step's own keys; returns true when it took the key. Enter, Esc and Tab stay the flow's. */
export type ZenKey = (event: KeyEvent) => boolean;
export const ZenKeys = createContext<MutableRefObject<ZenKey | undefined>>({ current: undefined });

/** Hands the flow this step's keys for as long as it is drawn. */
export function useZenKeys(handler: ZenKey): void {
  const slot = useContext(ZenKeys);
  useLayoutEffect(() => {
    slot.current = handler;
    return () => {
      if (slot.current === handler) slot.current = undefined;
    };
  });
}

/** Moves `at` by an arrow key within `count` rows, or returns undefined for any other key. */
export const moveKey = (event: KeyEvent, at: number, count: number): number | undefined =>
  event.key === "ArrowDown"
    ? Math.min(count - 1, at + 1)
    : event.key === "ArrowUp"
      ? Math.max(0, at - 1)
      : undefined;

/** One row of a choice list; `plain` rows carry no mark. */
export interface ZenItem {
  readonly key: string;
  readonly label: string;
  readonly sub?: string | undefined;
  readonly on?: boolean;
  readonly tone?: ZenTone;
  readonly disabled?: boolean;
  readonly indent?: number;
  readonly plain?: boolean;
  /** A check box inside a radio list. */
  readonly box?: boolean;
  readonly head?: string;
}

const cut = (text: string, room: number, dots: string): string =>
  Array.from(text).length <= room
    ? text
    : `${Array.from(text)
        .slice(0, Math.max(0, room - dots.length))
        .join("")}${dots}`;

function Row({
  at,
  here,
  className,
  children,
  onPress,
}: {
  readonly at: number;
  readonly here: boolean;
  readonly className: string;
  readonly children: ReactNode;
  readonly onPress?: (() => void) | undefined;
}): ReactElement {
  const reveal = useContext(Reveal);
  const node = useRef<DirectHandle>(null);
  useEffect(() => {
    if (here && node.current !== null) reveal(node.current);
  }, [here, reveal]);
  return (
    <div
      ref={node}
      data-testid={`onboarding-zen-row-${at}`}
      className={`flex flex-row whitespace-pre ${here ? "bg-selected" : ""} ${className}`}
      {...(onPress === undefined ? {} : { onPointerDown: onPress })}
    >
      {children}
    </div>
  );
}

/** Rows with a `▸` on the current one; Space picks. `multi` draws check boxes, otherwise a radio dot. */
export function ZenChoices({
  items,
  at,
  multi = false,
  onPress,
}: {
  readonly items: readonly ZenItem[];
  readonly at: number;
  readonly multi?: boolean;
  /** A click on row `index`. */
  readonly onPress: (index: number) => void;
}): ReactElement {
  const { config } = useEnvironment();
  const ascii = config.appearance.ascii;
  const cols = useZenCols();
  const dots = ascii ? "..." : "\u2026";
  const mark = (on: boolean, box?: boolean): string =>
    multi || box ? (on ? "[x]" : "[ ]") : ascii ? (on ? "(*)" : "( )") : on ? "(\u25cf)" : "( )";
  return (
    <>
      {items.map((item, index) => {
        const here = index === at;
        const lead = " ".repeat(item.indent ?? 0);
        const room = cols - 6 - lead.length - 3;
        const sub =
          item.sub !== undefined &&
          item.sub !== "" &&
          item.label.length + 2 + item.sub.length <= room
            ? `  ${item.sub}`
            : "";
        const label = cut(item.label, room - sub.length, dots).trimEnd();
        return (
          <div key={item.key} className="flex flex-col">
            {item.head !== undefined && (
              <span className="whitespace-pre text-subtle font-bold">{` ${item.head}`}</span>
            )}
            <Row
              at={index}
              here={here}
              className={tone(item.disabled ? "muted" : (item.tone ?? "ink"))}
              onPress={item.disabled ? undefined : () => onPress(index)}
            >
              <span className="text-accent">{here ? (ascii ? " > " : " \u25b8 ") : "   "}</span>
              <span>{lead}</span>
              <span className={item.on ? "text-accent" : "text-subtle"}>
                {item.disabled || item.plain ? "    " : `${mark(item.on === true, item.box)} `}
              </span>
              <span>{label}</span>
              <span className="text-subtle">{sub}</span>
            </Row>
          </div>
        );
      })}
    </>
  );
}

/** Wrapped, indented paragraph(s). */
export function ZenPara({
  children,
  as = "ink",
  indent = 3,
  center = false,
  bold = false,
}: {
  readonly children: string;
  readonly as?: ZenTone;
  readonly indent?: number;
  readonly center?: boolean;
  readonly bold?: boolean;
}): ReactElement {
  const cols = useZenCols();
  const pad = center ? 2 : indent;
  return (
    <>
      {wrapRows(children, cols - pad - 2).map((line, index) => (
        <span
          key={index}
          className={`whitespace-pre ${tone(as)} ${bold ? "font-bold" : ""} ${center ? "text-center" : ""}`}
        >
          {center ? line : `${" ".repeat(indent)}${line}`}
        </span>
      ))}
    </>
  );
}

/** One line: pieces in their own tones, indented. */
export function ZenLine({
  indent = 3,
  children,
}: {
  readonly indent?: number;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-row whitespace-pre">
      <span className="whitespace-pre">{" ".repeat(indent)}</span>
      {children}
    </div>
  );
}

/** Label over value, both centred. */
export function ZenStack({
  rows,
}: {
  readonly rows: readonly (readonly [string, string, ZenTone?])[];
}): ReactElement {
  return (
    <>
      {rows.map(([label, value, as]) => (
        <div key={label} className="flex flex-col">
          <ZenPara center as="muted">
            {label}
          </ZenPara>
          <ZenPara center as={as ?? "ink"}>
            {value}
          </ZenPara>
          <span> </span>
        </div>
      ))}
    </>
  );
}

/** A centred block `width` cells wide (less on a narrow window). */
export function ZenCentered({
  width,
  children,
}: {
  readonly width: number;
  readonly children: ReactNode;
}): ReactElement {
  const cols = Math.min(width, useZenCols());
  return (
    <div className="flex flex-col mx-auto" style={{ width: `${cols}ch` }}>
      {children}
    </div>
  );
}

/** A `Search: /` line the `/` key opens; the typed text edits in place. */
export function useSearch(placeholder: string): {
  readonly query: string;
  readonly active: boolean;
  readonly keys: ZenKey;
  readonly view: ReactElement;
} {
  const text = useEnvironment().config.onboarding.text;
  const slash = text["zenSearchSlash"] ?? "/";
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(false);
  const keys: ZenKey = (event) => {
    if (!active) {
      if (event.key !== slash) return false;
      setActive(true);
      return true;
    }
    if (event.key === "Enter" || event.key === "Escape") setActive(false);
    else if (event.key === "Space") setQuery((q) => `${q} `);
    else if (event.key === "Backspace") setQuery((q) => Array.from(q).slice(0, -1).join(""));
    else if (Array.from(event.key).length === 1) setQuery((q) => q + event.key);
    else return false;
    return true;
  };
  const view = (
    <>
      <span className="text-subtle">{`   ${text["zenSearch"] ?? ""} `}</span>
      {active ? (
        query === "" ? (
          <span className="text-subtle-low">{placeholder}</span>
        ) : (
          <span className="text-ink">{`${query}\u2582`}</span>
        )
      ) : (
        <span className={query === "" ? "text-subtle-low" : "text-ink"}>{query || slash}</span>
      )}
    </>
  );
  return { query, active, keys, view };
}
