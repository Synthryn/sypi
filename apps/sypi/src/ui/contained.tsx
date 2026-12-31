import { Component, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { Button, Dialog, Modal, ModalOverlay } from "@synthryn/sytui";
import { diagnostics } from "../diagnostics.ts";
import { attempts } from "../state/attempts.ts";
import { Veil } from "./modals-open.ts";

const reported = new Set<string>();

/** Logs a failure once: streaming text fails again on every token. */
function report(what: string, error: unknown, stack: string): void {
  const text = `${what} could not be drawn: ${String(error)}`;
  if (reported.has(text)) return;
  reported.add(text);
  diagnostics.report(`${text}${stack}`);
}

const subscribeAttempts = (listener: () => void): (() => void) => attempts.subscribe(listener);
const countAttempts = (): number => attempts.get();
const noAttempts = (): number => 0;

interface ContainedProps {
  /** Names the part in the fallback and in the log. */
  readonly what: string;
  /** `line` draws in place, `page` fills the room and takes the keys, `overlay` floats in a modal. */
  readonly shape?: "line" | "page" | "overlay";
  /** New values draw the part again. */
  readonly resetKeys?: readonly unknown[];
  /** How the part is closed; without it an overlay only hides itself until the next action. */
  readonly onClose?: () => void;
  readonly children?: ReactNode;
}

interface BoundaryState {
  readonly failure: { readonly error: unknown } | null;
  readonly hidden: boolean;
  readonly keys: readonly unknown[];
}

const same = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((value, at) => Object.is(value, b[at]));

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 300);

class Boundary extends Component<ContainedProps & { readonly attempt: number }, BoundaryState> {
  override state: BoundaryState = { failure: null, hidden: false, keys: [] };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { failure: { error }, hidden: false };
  }

  static getDerivedStateFromProps(
    props: ContainedProps & { readonly attempt: number },
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    const keys = [...(props.resetKeys ?? []), props.attempt];
    return same(keys, state.keys) ? null : { keys, failure: null, hidden: false };
  }

  override componentDidCatch(
    error: unknown,
    info: { readonly componentStack?: string | null },
  ): void {
    report(this.props.what, error, info.componentStack ?? "");
  }

  readonly #retry = (): void => this.setState({ failure: null, hidden: false });
  readonly #close = (): void => {
    this.setState({ hidden: true });
    this.props.onClose?.();
  };

  override render(): ReactNode {
    const { failure, hidden } = this.state;
    const { what, shape = "line", onClose, children } = this.props;
    if (failure === null) return children;
    if (hidden) return null;
    const closes = shape !== "line" || onClose !== undefined;
    const card = (
      <div
        role="alert"
        data-testid="contained"
        className={`flex flex-col ${shape === "page" ? "flex-1 min-h-0 p-2" : ""}`}
        onKeyDown={(event) => {
          // In place, Escape belongs to the sheet or page around the part.
          if (shape === "line" || event.key !== "Escape") return;
          event.preventDefault();
          this.#close();
        }}
      >
        <span className="text-danger">{`${what} could not be drawn`}</span>
        <span className="text-subtle break-words">{messageOf(failure.error)}</span>
        <div className="flex flex-row gap-2">
          <Button className={() => "text-primary"} onPress={this.#retry}>
            Try again
          </Button>
          {closes && (
            <Button className={() => "text-ink"} autoFocus onPress={this.#close}>
              Close
            </Button>
          )}
        </div>
      </div>
    );
    if (shape !== "overlay") return card;
    return (
      <ModalOverlay
        isOpen
        isDismissable
        onOpenChange={(open) => !open && this.#close()}
        className={() => "w-full h-full flex flex-col items-center justify-center"}
      >
        <Modal>
          <Veil />
          <Dialog aria-label={`${what} failed`} className={() => "flex flex-col bg-overlay p-1"}>
            {card}
          </Dialog>
        </Modal>
      </ModalOverlay>
    );
  }
}

/** Keeps a failure while drawing `children` to this part of the screen. */
export function Contained(props: ContainedProps): ReactElement {
  // Only an overlay follows the count, so an action run does not redraw every boundary.
  const attempt = useSyncExternalStore(
    subscribeAttempts,
    props.shape === "overlay" ? countAttempts : noAttempts,
  );
  return <Boundary {...props} attempt={attempt} />;
}
