import { SytuiAppError, isSytuiError, type SytuiError } from "./errors.ts";

type Listener<Value> = (next: Value) => void;

const DEFAULT_AUTH_SNAPSHOT: SytuiAuthSnapshot = Object.freeze({
  status: "signed-out",
  principal: null,
  revision: 0,
  error: null,
});
const MAX_ADAPTER_ID_LENGTH = 128;
const MAX_ADAPTER_LABEL_LENGTH = 256;
const MAX_EDITOR_CONTENT_BYTES = 4 * 1024 * 1024;
const DEFAULT_EDITOR_CONTENT_BYTES = 1024 * 1024;
const MAX_SETTINGS_FIELDS = 128;

/** Result returned by the public, side-effect-free adapter contracts. */
export type SytuiAdapterResult<Value> =
  | Readonly<{ ok: true; value: Value }>
  | Readonly<{ ok: false; error: SytuiError }>;

/** A bounded state snapshot owned by the embedding application. */
export interface SytuiAuthPrincipal {
  readonly id: string;
  readonly label: string;
  readonly provider?: string;
}

export type SytuiAuthStatus = "authenticating" | "error" | "signed-in" | "signed-out";

/** Public authentication state; credentials and provider tokens never cross this boundary. */
export interface SytuiAuthSnapshot {
  readonly error: SytuiError | null;
  readonly principal: SytuiAuthPrincipal | null;
  readonly revision: number;
  readonly status: SytuiAuthStatus;
}

export type SytuiAuthActionType = "cancel-login" | "login" | "logout";

/** A semantic auth request that an application may handle in its own domain. */
export interface SytuiAuthAction {
  readonly requestId?: string;
  readonly type: SytuiAuthActionType;
}

export type SytuiAuthActionOutcome = "accepted" | "cancelled" | "completed" | "rejected";

export interface SytuiAuthActionDecision {
  readonly error?: unknown;
  readonly outcome: SytuiAuthActionOutcome;
  readonly snapshot?: SytuiAuthSnapshot;
}

export type SytuiAuthActionHandler = (
  action: SytuiAuthAction,
  snapshot: SytuiAuthSnapshot,
) => SytuiAuthActionDecision | Promise<SytuiAuthActionDecision>;

export interface SytuiAuthAdapterOptions {
  readonly initial?: SytuiAuthSnapshot;
  readonly onAction?: SytuiAuthActionHandler;
}

export interface SytuiAuthActionReceipt {
  readonly action: SytuiAuthAction;
  readonly error: SytuiError | null;
  readonly outcome: SytuiAuthActionOutcome;
  readonly revision: number;
}

/** Controlled auth state bridge. It never owns credentials, network, or process state. */
export interface SytuiAuthAdapter {
  readonly snapshot: SytuiAuthSnapshot;
  dispatch(action: SytuiAuthAction): Promise<SytuiAdapterResult<SytuiAuthActionReceipt>>;
  dispose(): void;
  setSnapshot(snapshot: SytuiAuthSnapshot): SytuiAdapterResult<SytuiAuthSnapshot>;
  subscribe(listener: (snapshot: SytuiAuthSnapshot) => void): () => void;
}

/** Create an application-owned login state bridge with fail-closed validation. */
export function createSytuiAuthAdapter(options: SytuiAuthAdapterOptions = {}): SytuiAuthAdapter {
  const initial = readAuthSnapshot(options.initial ?? DEFAULT_AUTH_SNAPSHOT);
  if (!initial.ok) throw new SytuiAppError(initial.error);
  let snapshot = initial.value;
  let disposed = false;
  const listeners = new Set<Listener<SytuiAuthSnapshot>>();

  const adapter: SytuiAuthAdapter = {
    get snapshot(): SytuiAuthSnapshot {
      return snapshot;
    },
    async dispatch(action: SytuiAuthAction): Promise<SytuiAdapterResult<SytuiAuthActionReceipt>> {
      const checkedAction = readAuthAction(action);
      if (!checkedAction.ok) return checkedAction;
      if (disposed) {
        return adapterFailure(
          "SYTUI_AUTH_ADAPTER_CLOSED",
          "sytui auth adapter is closed",
          "create a fresh auth adapter before dispatching another action",
        );
      }
      if (options.onAction === undefined) {
        return adapterFailure(
          "SYTUI_AUTH_HANDLER_UNAVAILABLE",
          "sytui auth action has no application handler",
          "provide onAction or handle the action outside the adapter",
        );
      }
      let decision: SytuiAuthActionDecision;
      try {
        decision = await options.onAction(checkedAction.value, snapshot);
      } catch (cause: unknown) {
        return adapterFailure(
          "SYTUI_AUTH_ACTION_FAILED",
          "sytui auth action failed",
          "repair the application auth handler and retry",
          cause,
        );
      }
      const checkedDecision = readAuthDecision(decision);
      if (!checkedDecision.ok) return checkedDecision;
      if (checkedDecision.value.snapshot !== undefined) {
        const updated = setSnapshot(checkedDecision.value.snapshot);
        if (!updated.ok) return updated;
      }
      const receipt = Object.freeze({
        action: checkedAction.value,
        error:
          checkedDecision.value.error === undefined && checkedDecision.value.outcome !== "rejected"
            ? null
            : toPublicError(
                "SYTUI_AUTH_ACTION_REJECTED",
                "sytui auth action was rejected",
                "inspect the application auth state before retrying",
                checkedDecision.value.error,
              ),
        outcome: checkedDecision.value.outcome,
        revision: snapshot.revision,
      });
      return success(receipt);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      listeners.clear();
    },
    setSnapshot(next: SytuiAuthSnapshot): SytuiAdapterResult<SytuiAuthSnapshot> {
      return setSnapshot(next);
    },
    subscribe(listener: (next: SytuiAuthSnapshot) => void): () => void {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
    },
  };

  return Object.freeze(adapter);

  function setSnapshot(next: SytuiAuthSnapshot): SytuiAdapterResult<SytuiAuthSnapshot> {
    if (disposed) {
      return adapterFailure(
        "SYTUI_AUTH_ADAPTER_CLOSED",
        "sytui auth adapter is closed",
        "create a fresh auth adapter before setting state",
      );
    }
    const checked = readAuthSnapshot(next);
    if (!checked.ok) return checked;
    if (checked.value.revision < snapshot.revision) {
      return adapterFailure(
        "SYTUI_AUTH_STALE_SNAPSHOT",
        "sytui auth snapshot is stale",
        "publish an auth snapshot with a monotonic revision",
      );
    }
    snapshot = checked.value;
    for (const listener of Array.from(listeners)) listener(snapshot);
    return success(snapshot);
  }
}

/** Codec used to reject malformed settings before they reach an app source. */
export interface SytuiSettingsCodec<Value> {
  readonly parse: (value: unknown) => SytuiAdapterResult<Value>;
}

export interface SytuiSettingsSnapshot<Value> {
  readonly revision: number;
  readonly values: Value;
}

export interface SytuiSettingsSource<Value> {
  readonly snapshot: SytuiSettingsSnapshot<Value>;
  dispose(): void;
  setValues(next: Value): SytuiAdapterResult<SytuiSettingsSnapshot<Value>>;
  subscribe(listener: (snapshot: SytuiSettingsSnapshot<Value>) => void): () => void;
  update(updater: (current: Value) => Value): SytuiAdapterResult<SytuiSettingsSnapshot<Value>>;
}

export interface SytuiSettingsSourceOptions<Value> {
  readonly codec: SytuiSettingsCodec<Value>;
  readonly initialValues: Value;
}

/** Create a validated, caller-owned settings source with synchronous updates. */
export function createSytuiSettingsSource<Value>(
  options: SytuiSettingsSourceOptions<Value>,
): SytuiSettingsSource<Value> {
  const initial = parseSettings(options.codec, options.initialValues);
  if (!initial.ok) throw new SytuiAppError(initial.error);
  let snapshot = Object.freeze({ revision: 0, values: initial.value });
  let disposed = false;
  const listeners = new Set<Listener<SytuiSettingsSnapshot<Value>>>();
  const source: SytuiSettingsSource<Value> = {
    get snapshot(): SytuiSettingsSnapshot<Value> {
      return snapshot;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      listeners.clear();
    },
    setValues(next: Value): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> {
      if (disposed) {
        return adapterFailure(
          "SYTUI_SETTINGS_SOURCE_CLOSED",
          "sytui settings source is closed",
          "create a fresh settings source before updating values",
        );
      }
      const parsed = parseSettings(options.codec, next);
      if (!parsed.ok) return parsed;
      snapshot = Object.freeze({ revision: snapshot.revision + 1, values: parsed.value });
      for (const listener of Array.from(listeners)) listener(snapshot);
      return success(snapshot);
    },
    subscribe(listener: (next: SytuiSettingsSnapshot<Value>) => void): () => void {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
    },
    update(updater: (current: Value) => Value): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> {
      if (disposed) {
        return adapterFailure(
          "SYTUI_SETTINGS_SOURCE_CLOSED",
          "sytui settings source is closed",
          "create a fresh settings source before updating values",
        );
      }
      let next: Value;
      try {
        next = updater(snapshot.values);
      } catch (cause: unknown) {
        return adapterFailure(
          "SYTUI_SETTINGS_UPDATE_FAILED",
          "sytui settings update failed",
          "repair the settings updater and retry",
          cause,
        );
      }
      return source.setValues(next);
    },
  };
  return Object.freeze(source);
}

export type SytuiSettingsFieldKind = "boolean" | "number" | "select" | "text";

export interface SytuiSettingsFieldDefinition<
  Value extends object,
  Key extends keyof Value & string,
> {
  readonly key: Key;
  readonly kind: SytuiSettingsFieldKind;
  readonly label: string;
  readonly parse: (input: string) => SytuiAdapterResult<Value[Key]>;
  readonly disabled?: boolean;
}

export type SytuiSettingsField<Value extends object> = {
  [Key in keyof Value & string]: SytuiSettingsFieldDefinition<Value, Key>;
}[keyof Value & string];

export interface SytuiSettingsFormSnapshot<Value> {
  readonly dirty: boolean;
  readonly revision: number;
  readonly values: Value;
}

export interface SytuiSettingsSubmitReceipt {
  readonly error: SytuiError | null;
  readonly outcome: "completed" | "failed";
  readonly revision: number;
}

export interface SytuiSettingsForm<Value extends object> {
  readonly fields: readonly SytuiSettingsField<Value>[];
  readonly snapshot: SytuiSettingsFormSnapshot<Value>;
  reset(): SytuiAdapterResult<SytuiSettingsSnapshot<Value>>;
  setField(
    key: keyof Value & string,
    input: string,
  ): SytuiAdapterResult<SytuiSettingsSnapshot<Value>>;
  submit(): Promise<SytuiAdapterResult<SytuiSettingsSubmitReceipt>>;
}

export interface SytuiSettingsFormOptions<Value extends object> {
  readonly fields: readonly SytuiSettingsField<Value>[];
  readonly onSubmit?: (values: Value) => void | Promise<void>;
  readonly source: SytuiSettingsSource<Value>;
}

/** Compose typed fields over a validated settings source without owning storage. */
export function createSytuiSettingsForm<Value extends object>(
  options: SytuiSettingsFormOptions<Value>,
): SytuiSettingsForm<Value> {
  if (options.fields.length === 0 || options.fields.length > MAX_SETTINGS_FIELDS) {
    throw new SytuiAppError({
      code: "SYTUI_SETTINGS_FIELDS_INVALID",
      message: "sytui settings form has an invalid field count",
      remedy: `provide between 1 and ${MAX_SETTINGS_FIELDS} bounded fields`,
    });
  }
  const fields = Object.freeze([...options.fields]);
  const initial = options.source.snapshot.values;
  const form: SytuiSettingsForm<Value> = {
    fields,
    get snapshot(): SytuiSettingsFormSnapshot<Value> {
      return Object.freeze({
        dirty: options.source.snapshot.revision !== 0,
        revision: options.source.snapshot.revision,
        values: options.source.snapshot.values,
      });
    },
    reset: (): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> =>
      options.source.setValues(initial),
    setField: (
      key: keyof Value & string,
      input: string,
    ): SytuiAdapterResult<SytuiSettingsSnapshot<Value>> => {
      const field = fields.find((candidate) => candidate.key === key);
      if (field === undefined) {
        return adapterFailure(
          "SYTUI_SETTINGS_FIELD_UNKNOWN",
          "sytui settings field is unknown",
          "choose a field declared by the settings form",
        );
      }
      if (field.disabled === true) {
        return adapterFailure(
          "SYTUI_SETTINGS_FIELD_DISABLED",
          "sytui settings field is disabled",
          "enable the field before editing its value",
        );
      }
      let parsed: SytuiAdapterResult<Value[keyof Value & string]>;
      try {
        parsed = field.parse(input);
      } catch (cause: unknown) {
        return adapterFailure(
          "SYTUI_SETTINGS_FIELD_INVALID",
          "sytui settings field rejected input",
          "provide a value accepted by the field parser",
          cause,
        );
      }
      if (!parsed.ok) return parsed;
      const current = options.source.snapshot.values;
      const next = Object.assign({}, current, { [key]: parsed.value }) as Value;
      return options.source.setValues(next);
    },
    submit: async (): Promise<SytuiAdapterResult<SytuiSettingsSubmitReceipt>> => {
      if (options.onSubmit === undefined) {
        return adapterFailure(
          "SYTUI_SETTINGS_SUBMIT_UNAVAILABLE",
          "sytui settings form has no submit handler",
          "provide onSubmit or persist the source from application code",
        );
      }
      const revision = options.source.snapshot.revision;
      try {
        await options.onSubmit(options.source.snapshot.values);
      } catch (cause: unknown) {
        return success(
          Object.freeze({
            error: toPublicError(
              "SYTUI_SETTINGS_SUBMIT_FAILED",
              "sytui settings submit failed",
              "repair the application settings handler and retry",
              cause,
            ),
            outcome: "failed" as const,
            revision,
          }),
        );
      }
      return success(Object.freeze({ error: null, outcome: "completed" as const, revision }));
    },
  };
  return Object.freeze(form);
}

export type SytuiExternalEditorMode = "open" | "save";

export interface SytuiExternalEditorRequest {
  readonly content: string;
  readonly filePath: string;
  readonly maxBytes?: number;
  readonly mode: SytuiExternalEditorMode;
  readonly requestId: string;
}

export type SytuiExternalEditorOutcome = "cancelled" | "completed" | "failed";

export interface SytuiExternalEditorCompletion {
  readonly content?: string;
  readonly error?: unknown;
  readonly outcome: SytuiExternalEditorOutcome;
}

export interface SytuiExternalEditorReceipt {
  readonly bytes: number;
  readonly content: string | null;
  readonly error: SytuiError | null;
  readonly filePath: string;
  readonly outcome: SytuiExternalEditorOutcome;
  readonly requestId: string;
}

export type SytuiExternalEditorHandoff = (
  request: SytuiExternalEditorRequest,
) => SytuiExternalEditorCompletion | Promise<SytuiExternalEditorCompletion>;

export interface SytuiExternalEditorAdapter {
  handoff(
    request: SytuiExternalEditorRequest,
  ): Promise<SytuiAdapterResult<SytuiExternalEditorReceipt>>;
}

/**
 * Create a bounded editor handoff. The callback is caller-owned: SyTUI never
 * spawns a process, opens a path, touches the network, or mutates a file.
 */
export function createSytuiExternalEditorAdapter(
  handoff: SytuiExternalEditorHandoff,
): SytuiExternalEditorAdapter {
  const adapter: SytuiExternalEditorAdapter = {
    async handoff(
      request: SytuiExternalEditorRequest,
    ): Promise<SytuiAdapterResult<SytuiExternalEditorReceipt>> {
      const checked = readEditorRequest(request);
      if (!checked.ok) return checked;
      let completion: SytuiExternalEditorCompletion;
      try {
        completion = await handoff(checked.value);
      } catch (cause: unknown) {
        return adapterFailure(
          "SYTUI_EDITOR_HANDOFF_FAILED",
          "sytui external editor handoff failed",
          "repair the caller-owned editor bridge and retry",
          cause,
        );
      }
      const checkedCompletion = readEditorCompletion(
        completion,
        checked.value.maxBytes ?? DEFAULT_EDITOR_CONTENT_BYTES,
      );
      if (!checkedCompletion.ok) return checkedCompletion;
      const content = checkedCompletion.value.content ?? null;
      return success(
        Object.freeze({
          bytes: content === null ? 0 : utf8Bytes(content),
          content,
          error:
            checkedCompletion.value.error === undefined
              ? null
              : toPublicError(
                  "SYTUI_EDITOR_HANDOFF_FAILED",
                  "sytui external editor handoff failed",
                  "repair the caller-owned editor bridge and retry",
                  checkedCompletion.value.error,
                ),
          filePath: checked.value.filePath,
          outcome: checkedCompletion.value.outcome,
          requestId: checked.value.requestId,
        }),
      );
    },
  };
  return Object.freeze(adapter);
}

export interface SytuiTransactionContext {
  readonly action: string;
  readonly failure: SytuiError;
  readonly transactionId: string;
}

export type SytuiTransactionRollbackOutcome =
  | "completed"
  | "failed"
  | "not-requested"
  | "unavailable";

export interface SytuiTransactionReceipt<Value> {
  readonly action: string;
  readonly error: SytuiError | null;
  readonly outcome: "committed" | "failed" | "rolled-back";
  readonly rollback: SytuiTransactionRollbackOutcome;
  readonly rollbackError: SytuiError | null;
  readonly transactionId: string;
  readonly value: Value | null;
}

export interface SytuiTransactionOptions<Value> {
  readonly action: string;
  readonly execute: (
    context: Readonly<{ action: string; transactionId: string }>,
  ) => Value | Promise<Value>;
  readonly rollback?: (context: SytuiTransactionContext) => void | Promise<void>;
  readonly transactionId: string;
}

/** Run one caller-owned action and always return a bounded rollback receipt. */
export async function runSytuiTransaction<Value>(
  options: SytuiTransactionOptions<Value>,
): Promise<SytuiAdapterResult<SytuiTransactionReceipt<Value>>> {
  if (!isSafeIdentifier(options.transactionId) || !isSafeIdentifier(options.action)) {
    return adapterFailure(
      "SYTUI_TRANSACTION_INPUT_INVALID",
      "sytui transaction identity is invalid",
      "use bounded non-control transaction and action identifiers",
    );
  }
  const context = Object.freeze({ action: options.action, transactionId: options.transactionId });
  let value: Value;
  try {
    value = await options.execute(context);
  } catch (cause: unknown) {
    const error = toPublicError(
      "SYTUI_TRANSACTION_FAILED",
      "sytui transaction action failed",
      "repair the action and retry",
      cause,
    );
    if (options.rollback === undefined) {
      return success<SytuiTransactionReceipt<Value>>(
        Object.freeze({
          action: options.action,
          error,
          outcome: "failed",
          rollback: "unavailable",
          rollbackError: null,
          transactionId: options.transactionId,
          value: null,
        }),
      );
    }
    const rollbackContext = Object.freeze({
      action: options.action,
      failure: error,
      transactionId: options.transactionId,
    });
    try {
      await options.rollback(rollbackContext);
      return success<SytuiTransactionReceipt<Value>>(
        Object.freeze({
          action: options.action,
          error,
          outcome: "rolled-back",
          rollback: "completed",
          rollbackError: null,
          transactionId: options.transactionId,
          value: null,
        }),
      );
    } catch (rollbackCause: unknown) {
      const rollbackError = toPublicError(
        "SYTUI_TRANSACTION_ROLLBACK_FAILED",
        "sytui transaction rollback failed",
        "restore application state before retrying the action",
        rollbackCause,
      );
      return success<SytuiTransactionReceipt<Value>>(
        Object.freeze({
          action: options.action,
          error,
          outcome: "failed",
          rollback: "failed",
          rollbackError,
          transactionId: options.transactionId,
          value: null,
        }),
      );
    }
  }
  return success<SytuiTransactionReceipt<Value>>(
    Object.freeze({
      action: options.action,
      error: null,
      outcome: "committed",
      rollback: "not-requested",
      rollbackError: null,
      transactionId: options.transactionId,
      value,
    }),
  );
}

function parseSettings<Value>(
  codec: SytuiSettingsCodec<Value>,
  value: unknown,
): SytuiAdapterResult<Value> {
  try {
    const parsed = codec.parse(value);
    if (
      !isRecord(parsed) ||
      typeof parsed.ok !== "boolean" ||
      (!parsed.ok && !isSytuiError(parsed.error))
    ) {
      return adapterFailure(
        "SYTUI_SETTINGS_CODEC_INVALID",
        "sytui settings codec returned an invalid result",
        "return a discriminated adapter result from the settings codec",
      );
    }
    return parsed;
  } catch (cause: unknown) {
    return adapterFailure(
      "SYTUI_SETTINGS_CODEC_FAILED",
      "sytui settings codec failed",
      "repair the settings codec and retry",
      cause,
    );
  }
}

function readAuthSnapshot(value: unknown): SytuiAdapterResult<SytuiAuthSnapshot> {
  if (!isRecord(value)) return malformed("auth snapshot");
  const status = value.status;
  const revision = value.revision;
  if (
    status !== "authenticating" &&
    status !== "error" &&
    status !== "signed-in" &&
    status !== "signed-out"
  ) {
    return malformed("auth status");
  }
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
    return malformed("auth revision");
  const principal =
    value.principal === null
      ? success<SytuiAuthPrincipal | null>(null)
      : readPrincipal(value.principal);
  if (!principal.ok) return principal;
  const error =
    value.error === null ? success<SytuiError | null>(null) : readPublicError(value.error);
  if (!error.ok) return error;
  if (status === "signed-in" && principal.value === null) return malformed("signed-in principal");
  if (status !== "signed-in" && principal.value !== null) return malformed("signed-out principal");
  if (status === "error" && error.value === null) return malformed("auth error");
  if (status !== "error" && error.value !== null) return malformed("unexpected auth error");
  return success(
    Object.freeze({ error: error.value, principal: principal.value, revision, status }),
  );
}

function readPrincipal(value: unknown): SytuiAdapterResult<SytuiAuthPrincipal> {
  if (!isRecord(value)) return malformed("auth principal");
  if (!isSafeIdentifier(value.id) || !isBoundedText(value.label, MAX_ADAPTER_LABEL_LENGTH, true))
    return malformed("auth principal");
  const provider = value.provider;
  if (provider !== undefined && !isSafeIdentifier(provider)) return malformed("auth provider");
  return success(
    Object.freeze({
      id: value.id,
      label: value.label,
      ...(provider === undefined ? {} : { provider }),
    }),
  );
}

function readAuthAction(value: unknown): SytuiAdapterResult<SytuiAuthAction> {
  if (!isRecord(value)) return malformed("auth action");
  if (value.type !== "cancel-login" && value.type !== "login" && value.type !== "logout") {
    return malformed("auth action type");
  }
  const requestId = value.requestId;
  if (requestId !== undefined && !isSafeIdentifier(requestId)) return malformed("auth request id");
  return success(
    Object.freeze({ type: value.type, ...(requestId === undefined ? {} : { requestId }) }),
  );
}

function readAuthDecision(value: unknown): SytuiAdapterResult<SytuiAuthActionDecision> {
  if (!isRecord(value)) return malformed("auth decision");
  const outcome = value.outcome;
  if (
    outcome !== "accepted" &&
    outcome !== "cancelled" &&
    outcome !== "completed" &&
    outcome !== "rejected"
  ) {
    return malformed("auth action outcome");
  }
  const snapshot = value.snapshot === undefined ? undefined : readAuthSnapshot(value.snapshot);
  if (snapshot !== undefined && !snapshot.ok) return snapshot;
  const error = value.error;
  return success(
    Object.freeze({
      outcome,
      ...(snapshot === undefined ? {} : { snapshot: snapshot.value }),
      ...(error === undefined ? {} : { error }),
    }),
  );
}

function readEditorRequest(value: unknown): SytuiAdapterResult<SytuiExternalEditorRequest> {
  if (!isRecord(value)) return malformed("editor request");
  const maxBytes = value.maxBytes ?? DEFAULT_EDITOR_CONTENT_BYTES;
  if (
    !isSafeIdentifier(value.requestId) ||
    !isBoundedText(value.filePath, MAX_ADAPTER_LABEL_LENGTH, false) ||
    (value.mode !== "open" && value.mode !== "save") ||
    typeof maxBytes !== "number" ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > MAX_EDITOR_CONTENT_BYTES
  ) {
    return invalidEditorRequest();
  }
  if (!isSafeContent(value.content, maxBytes)) return invalidEditorRequest();
  return success(
    Object.freeze({
      content: value.content,
      filePath: value.filePath,
      maxBytes,
      mode: value.mode,
      requestId: value.requestId,
    }),
  );
}

function invalidEditorRequest(): SytuiAdapterResult<never> {
  return adapterFailure(
    "SYTUI_EDITOR_REQUEST_INVALID",
    "sytui external editor request is invalid",
    "use a bounded path, UTF-16-safe content, and a supported editor mode",
  );
}

function readEditorCompletion(
  value: unknown,
  maxBytes: number,
): SytuiAdapterResult<SytuiExternalEditorCompletion> {
  if (!isRecord(value)) return malformed("editor completion");
  const outcome = value.outcome;
  if (outcome !== "cancelled" && outcome !== "completed" && outcome !== "failed") {
    return malformed("editor outcome");
  }
  const content = value.content;
  if (outcome === "completed") {
    if (!isSafeContent(content, maxBytes)) return malformed("editor content");
  } else if (content !== undefined) {
    return malformed("editor content");
  }
  const completion: SytuiExternalEditorCompletion = Object.freeze({
    ...(content === undefined ? {} : { content }),
    ...(value.error === undefined ? {} : { error: value.error }),
    outcome,
  });
  return success(completion);
}

function readPublicError(value: unknown): SytuiAdapterResult<SytuiError> {
  if (!isSytuiError(value)) return malformed("public error");
  return success(Object.freeze(value));
}

function toPublicError(code: string, message: string, remedy: string, cause?: unknown): SytuiError {
  return new SytuiAppError({
    code,
    message,
    remedy,
    ...(cause === undefined ? {} : { cause }),
  }).toJSON();
}

function adapterFailure<Value = never>(
  code: string,
  message: string,
  remedy: string,
  cause?: unknown,
): SytuiAdapterResult<Value> {
  return Object.freeze({ ok: false as const, error: toPublicError(code, message, remedy, cause) });
}

function malformed<Value>(subject: string): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_ADAPTER_INPUT_INVALID",
    `sytui ${subject} is malformed`,
    `provide a complete bounded ${subject}`,
  );
}

function success<Value>(value: Value): SytuiAdapterResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSafeIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ADAPTER_ID_LENGTH &&
    isSafeText(value, false)
  );
}

function isBoundedText(
  value: unknown,
  maxLength: number,
  allowWhitespace: boolean,
): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    isSafeText(value, allowWhitespace)
  );
}

function isSafeContent(value: unknown, maxBytes: number): value is string {
  return typeof value === "string" && isSafeText(value, true) && utf8Bytes(value) <= maxBytes;
}

function isSafeText(value: string, allowWhitespace: boolean): boolean {
  if (!isWellFormedText(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x1b || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return false;
    if (!allowWhitespace && code <= 0x1f) return false;
    if (allowWhitespace && code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d)
      return false;
  }
  return true;
}

function isWellFormedText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).byteLength;
