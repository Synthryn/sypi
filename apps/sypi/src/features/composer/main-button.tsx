import { useEffect, useRef, type ReactElement } from "react";
import { cells } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Kbd } from "../../ui/kbd.tsx";

/** Longer than a double click: its second press lands on Stop, where Send just was. */
const DOUBLE_PRESS_MILLIS = 600;

/** What Send does with a message while a reply runs, for a screen reader. */
const WHILE_RUNNING = {
  queue: "waits until the reply ends",
  interrupt: "stops the reply first",
  steer: "goes into the running reply",
} as const;

/**
 * Stop's press: it does nothing until Stop has been there for a moment, and each press meanwhile
 * starts the wait again, so neither a double click nor a held Enter on Send ends the reply.
 */
function useStopPress(shown: boolean, onStop: () => void): () => void {
  const armed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wait = (): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      armed.current = true;
    }, DOUBLE_PRESS_MILLIS);
  };
  useEffect(() => {
    if (!shown) return undefined;
    wait();
    return () => {
      clearTimeout(timer.current);
      armed.current = false;
    };
  }, [shown]);
  return () => (armed.current ? onStop() : wait());
}

/**
 * The box's one button: Stop while a reply runs and there is nothing to send, else Send. Both faces
 * have one width, so the text beside them stays where it is.
 */
export function MainButton({
  running,
  ready,
  cap,
  onSend,
  onStop,
}: {
  readonly running: boolean;
  /** Whether there is something to send. */
  readonly ready: boolean;
  /** The key drawn in Send; undefined where there is no room for it. */
  readonly cap: string | undefined;
  readonly onSend: () => void;
  readonly onStop: () => void;
}): ReactElement {
  const { composer, queue } = useEnvironment().config;
  const stops = running && !ready;
  const stop = useStopPress(stops, onStop);
  const words = Math.max(cells(composer.sendLabel), cells(composer.stopLabel));
  // Two columns of padding at each side, the icon and its gap, the key cap with its own.
  const columns = 6 + words + (cap === undefined ? 0 : cells(cap) + 3);
  return (
    <div className="flex flex-col shrink-0" style={{ minWidth: `${columns}ch` }}>
      {stops ? (
        <Button
          key="main"
          icon="stop"
          variant="secondary"
          iconOnly={false}
          label={composer.stopLabel}
          testId="composer-stop"
          className="w-full"
          onPress={stop}
        />
      ) : (
        <Button
          key="main"
          icon="send"
          variant="primary"
          disabled={!ready}
          iconOnly={false}
          label={composer.sendLabel}
          {...(running ? { name: `${composer.sendLabel}, ${WHILE_RUNNING[queue.sendMode]}` } : {})}
          testId="composer-send"
          className="w-full"
          trailing={cap === undefined ? undefined : <Kbd on={ready}>{cap}</Kbd>}
          onPress={onSend}
        />
      )}
    </div>
  );
}
