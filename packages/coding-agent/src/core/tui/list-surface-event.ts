/**
 * sypi-core/tui/event — one input pipeline for keyboard and pointer.
 *
 * A binding declares both forms of the same capability, and `key()` and
 * `pointer()` are two decoders over that one table — neither device is modelled
 * as the other's adapter, and neither can gain an affordance the other lacks
 * without {@link parityGaps} reporting it. The legend reads the same table, so
 * an advertised affordance and an accepted one cannot drift apart.
 *
 * Pipeline order, which the host owes this module: decode mouse bytes, resolve
 * the global gestures (see `escape.ts`), then hand what is left to the focused
 * layer's table (see `focus.ts`). Abort is resolved before focus, which is what
 * makes it work from any focus state.
 */
/** Normalized SGR-1006 mouse input supplied by the host adapter. */
export interface SgrMouseEvent {
  readonly release: boolean;
  readonly wheel: -1 | 1 | null;
  readonly motion: boolean;
  readonly leftClick: boolean;
}

/** Which device produced an intent. Recorded, never used to pick a code path. */
export type InputSource = "key" | "pointer";

/** What an input asked the focused surface to do. */
export type IntentKind =
  | "move"
  | "page"
  | "first"
  | "last"
  | "point"
  | "activate"
  | "pin"
  | "cancel"
  | "abort"
  | "text";

/**
 * A decoded input. Every field is present so a construction site never has to
 * reason about optionality; `index` is `undefined` when the input named no item.
 */
export interface Intent {
  readonly kind: IntentKind;
  readonly source: InputSource;
  /** Signed steps for `move`/`page`; 0 for every other kind. */
  readonly delta: number;
  /** The item the input named outright, or undefined when it named none. */
  readonly index: number | undefined;
  /** Raw bytes; non-empty only for `text`. */
  readonly data: string;
}

/**
 * The user-visible ability a binding serves. Parity is asserted per capability
 * rather than per binding: keyboard reaches an item by stepping a cursor and a
 * pointer reaches it by naming one, and those are the same ability.
 */
export type Capability = "cursor" | "commit" | "pin" | "dismiss" | "abort" | "type";

/** How a pointer expresses a binding. `chrome` is a click on a surface's frame. */
export type PointerForm = "wheel" | "hover" | "click" | "chrome" | "outside";

/** One key stroke and the signed step it carries (0 when it carries none). */
export type KeyStroke = readonly [data: string, delta: number];

export interface Binding {
  readonly kind: IntentKind;
  readonly capability: Capability;
  /** Key strokes that trigger it; empty when the capability has no key form. */
  readonly keys: readonly KeyStroke[];
  /** Legend text for the keys. Empty when `keys` is empty. */
  readonly keyHint: string;
  /** Pointer forms that trigger it; empty when the capability has no pointer form. */
  readonly pointers: readonly PointerForm[];
  /** Legend text for the pointer forms. Empty when `pointers` is empty. */
  readonly pointerHint: string;
  /** Verb the legend shows. */
  readonly action: string;
}

export const KEY_UP = "\x1b[A";
export const KEY_DOWN = "\x1b[B";
export const KEY_ENTER = "\r";
export const KEY_ESC = "\x1b";
export const KEY_SPACE = " ";
export const KEY_PAGE_UP = "\x1b[5~";
export const KEY_PAGE_DOWN = "\x1b[6~";
export const KEY_HOME = "\x1b[H";
export const KEY_END = "\x1b[F";

/**
 * Where the pointer landed. `zone` is the surface's own answer — a hit-tester
 * that cannot place a pointer returns `outside`, which is always safe.
 */
export interface PointerHit {
  /** Item under the pointer, or undefined when it is over none. */
  readonly index: number | undefined;
  readonly zone: "item" | "chrome" | "outside";
}

/** A hit retained between a left-button press and its matching release. */
export type PointerCapture = PointerHit;

function intent(
  kind: IntentKind,
  source: InputSource,
  delta: number,
  index: number | undefined,
  data: string,
): Intent {
  return { kind, source, delta, index, data };
}

/** Step the focused item. Keyboard steps relatively, a pointer names absolutely. */
export const CURSOR_BINDING: Binding = {
  kind: "move",
  capability: "cursor",
  keys: [
    [KEY_UP, -1],
    [KEY_DOWN, 1],
  ],
  keyHint: "↑↓",
  pointers: ["wheel", "hover"],
  pointerHint: "wheel",
  action: "move",
};

/** Jump a window. Shares `cursor`, so it owes no pointer form of its own. */
export const PAGE_BINDING: Binding = {
  kind: "page",
  capability: "cursor",
  keys: [
    [KEY_PAGE_UP, -1],
    [KEY_PAGE_DOWN, 1],
  ],
  keyHint: "pgup/pgdn",
  pointers: [],
  pointerHint: "",
  action: "page",
};

export const COMMIT_BINDING: Binding = {
  kind: "activate",
  capability: "commit",
  keys: [[KEY_ENTER, 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "open",
};

/**
 * Dismiss. `q` is here as well as Esc because a soft keyboard has no Esc; the
 * pointer form is a click on anything outside the surface.
 */
export const DISMISS_BINDING: Binding = {
  kind: "cancel",
  capability: "dismiss",
  keys: [
    [KEY_ESC, 0],
    ["q", 0],
  ],
  keyHint: "q/esc",
  pointers: ["outside"],
  pointerHint: "click outside",
  action: "close",
};

/**
 * Stick an item open past the cursor. Opt-in: expansion follows focus by
 * default, so only a surface that also wants pinning registers this.
 */
export const PIN_BINDING: Binding = {
  kind: "pin",
  capability: "pin",
  keys: [[KEY_SPACE, 0]],
  keyHint: "space",
  pointers: ["chrome"],
  pointerHint: "click the header",
  action: "pin",
};

/**
 * Global abort. Not part of a surface table — the host resolves it before
 * focus — but declared here so its pointer obligation is stated rather than
 * assumed: a run indicator the user can click is the pointer's abort.
 */
export const ABORT_BINDING: Binding = {
  kind: "abort",
  capability: "abort",
  keys: [[KEY_ESC, 0]],
  keyHint: "esc",
  pointers: ["click"],
  pointerHint: "click the run indicator",
  action: "stop",
};

/** The table every list-shaped surface starts from. */
export const STANDARD_BINDINGS: readonly Binding[] = [
  CURSOR_BINDING,
  PAGE_BINDING,
  COMMIT_BINDING,
  DISMISS_BINDING,
];

/**
 * Capabilities that legitimately have one form only, with the reason. Text
 * entry is keyboard-only because a terminal offers no pointer text entry —
 * paste is the terminal's own gesture, below this layer.
 */
export const PARITY_EXEMPT: ReadonlyMap<Capability, string> = new Map([
  ["type", "a terminal offers no pointer text entry; paste is the terminal's own gesture"],
]);

/**
 * Capabilities reachable by one device but not the other. A non-empty result
 * is an incomplete surface, not a simplified one.
 */
export function parityGaps(bindings: readonly Binding[]): readonly Capability[] {
  const keyed = new Set<Capability>();
  const pointed = new Set<Capability>();
  for (const binding of bindings) {
    if (binding.keys.length > 0) keyed.add(binding.capability);
    if (binding.pointers.length > 0) pointed.add(binding.capability);
  }
  const gaps: Capability[] = [];
  for (const capability of new Set([...keyed, ...pointed])) {
    if (PARITY_EXEMPT.has(capability)) continue;
    if (!keyed.has(capability) || !pointed.has(capability)) gaps.push(capability);
  }
  return gaps;
}

/**
 * A surface's accepted inputs: one table, two decoders, one legend source.
 * Key lookup is exact-bytes; the first binding that claims a stroke wins.
 */
export class BindingTable {
  readonly rows: readonly Binding[];

  private readonly byKey = new Map<string, { readonly binding: Binding; readonly delta: number }>();
  private readonly byPointer = new Map<PointerForm, Binding>();

  constructor(rows: readonly Binding[] = STANDARD_BINDINGS) {
    this.rows = rows;
    for (const binding of rows) {
      for (const [data, delta] of binding.keys) {
        if (!this.byKey.has(data)) this.byKey.set(data, { binding, delta });
      }
      for (const form of binding.pointers) {
        if (!this.byPointer.has(form)) this.byPointer.set(form, binding);
      }
    }
  }

  /**
   * Decode key bytes. Unclaimed bytes become a `text` intent rather than
   * vanishing, so an editor sharing the pipeline still receives them.
   */
  key(data: string): Intent {
    const hit = this.byKey.get(data);
    if (hit === undefined) return intent("text", "key", 0, undefined, data);
    return intent(hit.binding.kind, "key", hit.delta, undefined, "");
  }

  /**
   * Decode a mouse report against a hit-test result, or `undefined` when no
   * binding claims it. Mounted surfaces pass the retained press hit for a
   * release, so a drag away from an item cannot activate it on button-up.
   */
  pointer(event: SgrMouseEvent, hit: PointerHit, capture?: PointerCapture): Intent | undefined {
    if (event.release) {
      if (capture === undefined || !sameHit(capture, hit)) return undefined;
      if (capture.zone === "outside") return this.emit("outside", "pointer", 0, undefined);
      if (capture.index === undefined) return undefined;
      return this.emit(capture.zone === "chrome" ? "chrome" : "click", "pointer", 0, capture.index);
    }
    if (event.wheel !== null) {
      // A wheel notch outside the surface belongs to whatever is under it.
      if (hit.zone === "outside") return undefined;
      return this.emit("wheel", "pointer", event.wheel, undefined);
    }
    if (event.motion) {
      // Hover is the pointer's absolute form of the cursor binding, so it
      // reports `point` rather than that binding's relative `move`.
      if (hit.index === undefined || this.withPointer("hover") === undefined) return undefined;
      return intent("point", "pointer", 0, hit.index, "");
    }
    if (!event.leftClick) return undefined;
    if (hit.zone === "outside") return this.emit("outside", "pointer", 0, undefined);
    if (hit.index === undefined) return undefined;
    // The mounted bridge deliberately defers this form until release so a
    // drag-away cannot activate a row. Direct table consumers retain the
    // original immediate decoder contract.
    return this.emit(hit.zone === "chrome" ? "chrome" : "click", "pointer", 0, hit.index);
  }

  /** Whether a left-button press on `hit` can own its matching release. */
  canCapture(hit: PointerHit): boolean {
    if (hit.zone === "outside") return this.claims("outside");
    if (hit.index === undefined) return false;
    return this.claims(hit.zone === "chrome" ? "chrome" : "click");
  }

  /** Capabilities this table leaves reachable by one device only. */
  gaps(): readonly Capability[] {
    return parityGaps(this.rows);
  }

  /**
   * Whether any binding accepts `form`. A hit-tester asks before reporting a
   * zone, so it never names one this table would silently discard.
   */
  claims(form: PointerForm): boolean {
    return this.withPointer(form) !== undefined;
  }

  private withPointer(form: PointerForm): Binding | undefined {
    return this.byPointer.get(form);
  }

  /** The intent for the first binding carrying `form`, or undefined when none does. */
  private emit(
    form: PointerForm,
    source: InputSource,
    delta: number,
    index: number | undefined,
  ): Intent | undefined {
    const binding = this.withPointer(form);
    return binding === undefined ? undefined : intent(binding.kind, source, delta, index, "");
  }
}

function sameHit(left: PointerHit, right: PointerHit): boolean {
  return left.index === right.index && left.zone === right.zone;
}
