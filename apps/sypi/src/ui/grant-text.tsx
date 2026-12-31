import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { useRenderContext, type DirectHandle } from "@synthryn/sytui";
import { boxesOver, inSight } from "../shell/main-area.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { useOverPage } from "./modals-open.ts";
import { afterQuiet } from "./press-guard.ts";

/** What the rule asks of a box that scrolls. */
export interface ScrollingBox extends Pick<DirectHandle, "getRect" | "getScroll"> {
  readonly scrollTo: (row: number, options?: { readonly smooth?: boolean }) => void;
}

/** The box that scrolls what is in it: a sheet's content box, a page's. */
export const ScrollBox = createContext<RefObject<ScrollingBox | null> | undefined>(undefined);

/** Whether another sheet lies over the one this is in; undefined outside a sheet. */
export const SheetCovered = createContext<boolean | undefined>(undefined);

interface Read {
  readonly subject: string;
  /** Rows that were in sight one after the other from the first, and how many there are. */
  readonly read: number;
  readonly all: number;
}

/** What a sheet or page that grants something hangs its words and its granting buttons on. */
export interface GrantGate {
  /** For {@link GrantText} alone: what is in it, and where it takes its measurements. */
  readonly subject: string;
  readonly measured: (rows: Omit<Read, "subject">) => void;
  readonly look: RefObject<(() => Look | undefined) | undefined>;
  /** Words are unread: the button that grants then says that it shows them. */
  readonly rest: boolean;
  /**
   * Runs `grant` once all of the words were in sight, none jumped over. While some are unread it
   * shows the next page of them instead; after that the last page stays for the guard's time first.
   */
  readonly allow: (grant: () => void) => void;
}

interface Look {
  readonly read: number;
  readonly all: number;
  /** Brings the first unread row to the top of the scrolling box. */
  readonly next: () => void;
}

/**
 * The rule for everything a person opens that grants, installs, enables or saves something: nothing
 * is allowed before all of `words`, which name what is in the {@link GrantText}, was shown. Where
 * all of it fits, one press is enough. A refusal needs no gate.
 */
export function useGrantGate(words: string): GrantGate {
  const { config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const subject = `${columns} ${rows} ${words}`;
  const [seen, setSeen] = useState<Read>();
  const look = useRef<() => Look | undefined>(undefined);
  const measured = useCallback(
    ({ read, all }: Omit<Read, "subject">): void =>
      setSeen((was) =>
        was?.subject === subject && was.read === read && was.all === all
          ? was
          : { subject, read, all },
      ),
    [subject],
  );
  const known = seen?.subject === subject;
  const rest = known && seen.read < seen.all;
  // Set while a page of these words was unread: the press that showed the last one must not allow it.
  const waits = useRef<string>(undefined);
  const guard = config.ask.permissionGuardMillis;
  useEffect(() => {
    if (rest) waits.current = subject;
    else if (known && waits.current === subject)
      return afterQuiet(guard, () => {
        waits.current = undefined;
      });
    return undefined;
  }, [rest, known, subject, guard]);
  const allow = (grant: () => void): void => {
    // Measured again: the box can have grown around words that did not move.
    const now = look.current?.();
    if (now === undefined) return;
    if (now.read < now.all) return now.next();
    if (rest || waits.current === subject) return;
    grant();
  };
  return { subject, measured, look, rest, allow };
}

/**
 * The words a {@link GrantGate} waits for: everything that says what is granted, and no control.
 * It lies in a box that scrolls and offers itself as {@link ScrollBox}.
 */
export function GrantText({
  gate,
  className = "",
  children,
}: {
  readonly gate: GrantGate;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  // Other words, or a resized window, are other rows: they are measured afresh.
  return (
    <Measured key={gate.subject} gate={gate} className={className}>
      {children}
    </Measured>
  );
}

function Measured({
  gate: { measured, look },
  className,
  children,
}: {
  readonly gate: GrantGate;
  readonly className: string;
  readonly children: ReactNode;
}): ReactElement {
  const box = useContext(ScrollBox);
  const covered = useContext(SheetCovered);
  const { columns, rows } = useRenderContext().viewport;
  const sheet = covered !== undefined;
  const over = useOverPage(sheet) || covered === true;
  const boxes = useStore(boxesOver, (all) => all);
  const text = useRef<DirectHandle>(null);
  const read = useRef(0);
  const drawn = useRef("");
  const take = useCallback((): Look | undefined => {
    const words = text.current?.getRect();
    const frame = box?.current?.getRect();
    if (!words || !frame) return undefined;
    // Wrapped to another width, the same words are other rows.
    const size = `${words.width} ${words.height}`;
    if (drawn.current !== size) read.current = 0;
    drawn.current = size;
    const top = frame.row - words.row;
    if (!over && top <= read.current && inSight(frame, { columns, rows }, sheet))
      read.current = Math.min(words.height, Math.max(read.current, top + frame.height));
    const found = { read: read.current, all: words.height };
    measured(found);
    return {
      ...found,
      next: () => {
        const at = box?.current?.getScroll()?.offset.row ?? 0;
        // The page repeats the last row, unless that is all the room there is.
        const from = Math.max(0, found.read - (frame.height < 2 ? 0 : 1));
        box?.current?.scrollTo(Math.max(0, at + from - top), { smooth: false });
      },
    };
  }, [box, columns, rows, over, sheet, measured]);
  useEffect(() => {
    look.current = take;
    // What covers the words can come and go without their moving.
    take();
    return () => {
      if (look.current === take) look.current = undefined;
    };
  }, [look, take, boxes]);
  return (
    <div
      ref={text}
      className={`flex flex-col shrink-0 ${className}`}
      onLayoutChange={() => void take()}
    >
      {children}
    </div>
  );
}
