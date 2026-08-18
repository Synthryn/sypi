export interface SettingsSurfaceMountError {
  readonly code: "mount-disposed" | "mount-source-failed";
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type SettingsSurfaceMountResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: SettingsSurfaceMountError }>;

export interface SettingsSurfaceMountSource<State> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  render(state: State): readonly string[];
  dispose(): void;
}

export interface SettingsSurfaceMountedSnapshot<State> {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly state: State;
  readonly rows: readonly string[];
  readonly status: "active" | "failed" | "disposed";
  readonly error: SettingsSurfaceMountError | null;
}

export interface SettingsSurfaceMountedApp<State> {
  readonly snapshot: SettingsSurfaceMountedSnapshot<State>;
  refresh(): SettingsSurfaceMountResult<SettingsSurfaceMountedSnapshot<State>>;
  dispose(): SettingsSurfaceMountResult<null>;
}

export interface SettingsSurfaceMount {
  <State>(source: SettingsSurfaceMountSource<State>): SettingsSurfaceMountedApp<State>;
}

export function mountSettingsSurface<State>(
  source: SettingsSurfaceMountSource<State>,
): SettingsSurfaceMountedApp<State> {
  return new MountedSettingsSurface(source);
}

class MountedSettingsSurface<State> implements SettingsSurfaceMountedApp<State> {
  readonly #source: SettingsSurfaceMountSource<State>;
  #snapshot: SettingsSurfaceMountedSnapshot<State>;
  #unsubscribe: (() => void) | null = null;
  #disposed = false;

  constructor(source: SettingsSurfaceMountSource<State>) {
    this.#source = source;
    const state = source.getSnapshot();
    this.#snapshot = snapshot({
      sessionGeneration: 1n,
      revision: 1n,
      state,
      rows: source.render(state),
      status: "active",
      error: null,
    });
    const unsubscribe = source.subscribe(() => {
      this.refresh();
    });
    if (typeof unsubscribe !== "function") {
      throw new TypeError("settings surface mount source returned an invalid subscription");
    }
    this.#unsubscribe = unsubscribe;
  }

  get snapshot(): SettingsSurfaceMountedSnapshot<State> {
    return this.#snapshot;
  }

  refresh(): SettingsSurfaceMountResult<SettingsSurfaceMountedSnapshot<State>> {
    if (this.#disposed) {
      return failure(
        mountError(
          "mount-disposed",
          "mount.refresh",
          ["an active settings surface mount"],
          ["disposed"],
          "create a new settings surface",
        ),
      );
    }
    try {
      const state = this.#source.getSnapshot();
      this.#snapshot = snapshot({
        sessionGeneration: this.#snapshot.sessionGeneration,
        revision: this.#snapshot.revision + 1n,
        state,
        rows: this.#source.render(state),
        status: "active",
        error: null,
      });
      return success(this.#snapshot);
    } catch (cause: unknown) {
      const error = mountError(
        "mount-source-failed",
        "mount.refresh",
        ["a source that returns settings rows without throwing"],
        [describeCause(cause)],
        "repair the settings surface source and refresh the mount again",
      );
      this.#snapshot = snapshot({ ...this.#snapshot, status: "failed", error });
      return failure(error);
    }
  }

  dispose(): SettingsSurfaceMountResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    const unsubscribe = this.#unsubscribe;
    this.#unsubscribe = null;
    let failureCause: unknown;
    try {
      unsubscribe?.();
    } catch (cause: unknown) {
      failureCause = cause;
    }
    try {
      this.#source.dispose();
    } catch (cause: unknown) {
      failureCause ??= cause;
    }
    if (failureCause === undefined) {
      this.#snapshot = snapshot({ ...this.#snapshot, status: "disposed", error: null });
      return success(null);
    }
    const error = mountError(
      "mount-source-failed",
      "mount.dispose",
      ["a non-throwing settings surface disposer"],
      [describeCause(failureCause)],
      "repair the settings surface source before mounting again",
    );
    this.#snapshot = snapshot({ ...this.#snapshot, status: "disposed", error });
    return failure(error);
  }
}

function snapshot<State>(
  value: SettingsSurfaceMountedSnapshot<State>,
): SettingsSurfaceMountedSnapshot<State> {
  return Object.freeze({ ...value, rows: Object.freeze([...value.rows]) });
}

function success<Value>(value: Value): SettingsSurfaceMountResult<Value> {
  return Object.freeze({ ok: true, value });
}

function failure<Value>(error: SettingsSurfaceMountError): SettingsSurfaceMountResult<Value> {
  return Object.freeze({ ok: false, error });
}

function mountError(
  code: SettingsSurfaceMountError["code"],
  operation: SettingsSurfaceMountError["operation"],
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): SettingsSurfaceMountError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    redacted: true,
  });
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
}
