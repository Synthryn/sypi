/** A button on a client toast; pressing it runs the client action `actionId` with `argument`. */
export interface ClientToastButton {
  readonly label: string;
  readonly actionId: string;
  readonly argument?: string;
}

export interface ClientToast {
  readonly text: string;
  readonly title?: string;
  readonly tone?: "info" | "success" | "warning" | "danger";
  /** Milliseconds on screen (whole number); 0 keeps it until dismissed. */
  readonly durationMs?: number;
  /** Run when the toast itself is pressed. */
  readonly actionId?: string;
  readonly argument?: string;
  /** At most three; the client drops the rest. */
  readonly buttons?: readonly ClientToastButton[];
}

/** A panel node id is at most this many bytes. */
const NODE_ID_BYTES = 256;
const MAX_BUTTONS = 3;

/**
 * The node id of a panel button that shows `toast` in the client (the `client:toast:` intent). The
 * client keeps it in its notification center with the buttons. Throws when the text is empty, a
 * number is not a whole one, there are too many buttons, or the id would pass the node id limit.
 */
export function clientToastNodeId(toast: ClientToast): string {
  if (toast.text === "") throw new TypeError("A client toast needs text");
  if (toast.durationMs !== undefined && !Number.isSafeInteger(toast.durationMs))
    throw new TypeError("A client toast's durationMs must be a whole number");
  if ((toast.buttons?.length ?? 0) > MAX_BUTTONS)
    throw new TypeError(`A client toast takes at most ${MAX_BUTTONS} buttons`);
  const id = `client:toast:${JSON.stringify(toast)}`;
  if (new TextEncoder().encode(id).length > NODE_ID_BYTES)
    throw new TypeError(`A client toast must fit a ${NODE_ID_BYTES}-byte node id`);
  return id;
}
