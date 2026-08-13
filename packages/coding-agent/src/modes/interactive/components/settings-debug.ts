import { Container, SettingsList, Spacer, Text, type SettingItem } from "@synthryn/sypi-tui";
import { looksLikeSecretKey, looksSecret } from "../../../core/secrets.ts";
import { ConfirmDialog, legendComponent, Picker } from "../../../core/tui/index.ts";
import {
  CURSOR_BINDING,
  type Binding,
  KEY_ENTER,
  KEY_ESC,
} from "../../../core/tui/list-surface-event.ts";
import { getSelectListTheme, getSettingsListTheme, type Theme, theme } from "../theme/theme.ts";

export interface DebugEnvironmentRow {
  readonly name: string;
  readonly displayValue: string;
  readonly detail: string;
}

export interface DebugSnapshotRow {
  readonly label: string;
  readonly value: string;
  readonly detail?: string;
}

export interface DebugSnapshotSection {
  readonly title: string;
  readonly rows: readonly DebugSnapshotRow[];
}

export type DebugEnvironment = Readonly<Record<string, string | undefined>>;

export interface DebugSettingsConfig {
  readonly isEnabled: () => boolean;
  readonly setEnabled: (enabled: boolean) => void;
  readonly readEnvironment: () => DebugEnvironment;
  readonly readRuntime: () => readonly DebugSnapshotSection[];
  readonly readHealth: () => readonly DebugSnapshotRow[];
  readonly readTrace: () => readonly DebugSnapshotRow[];
  readonly readProvenance: () => readonly DebugSnapshotSection[];
  readonly readRenderProbe: () => readonly DebugSnapshotRow[];
  readonly copySafeReport: () => Promise<boolean>;
  readonly writeLog: () => string;
  readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
}

const DEBUG_BACK_BINDING: Binding = {
  kind: "cancel",
  capability: "dismiss",
  keys: [[KEY_ESC, 0]],
  keyHint: "esc",
  pointers: [],
  pointerHint: "",
  action: "back",
};

const DEBUG_INSPECT_BINDING: Binding = {
  kind: "activate",
  capability: "commit",
  keys: [[KEY_ENTER, 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "inspect",
};

const DEBUG_LEGEND_BINDINGS = [CURSOR_BINDING, DEBUG_INSPECT_BINDING, DEBUG_BACK_BINDING] as const;

const DEBUG_MODAL_THEME = new Proxy(theme, {
  get(target, property, receiver): unknown {
    const value: unknown = Reflect.get(target, property, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  },
}) as Theme;

function debugLegend() {
  return legendComponent({
    bindings: DEBUG_LEGEND_BINDINGS,
    style: (text) => theme.fg("dim", `  ${text}`),
  });
}

export function withDebugModeRefresh(
  config: DebugSettingsConfig | undefined,
  refresh: (enabled: boolean) => void,
): DebugSettingsConfig | undefined {
  if (config === undefined) return undefined;
  return {
    ...config,
    setEnabled: (enabled) => {
      config.setEnabled(enabled);
      refresh(config.isEnabled());
    },
  };
}

const DEBUG_ENVIRONMENT_KEYS = [
  "COLORTERM",
  "EDITOR",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NODE_OPTIONS",
  "NO_MOTION",
  "SHELL",
  "SYPI_CODING_AGENT",
  "SYPI_CODING_AGENT_DIR",
  "SYPI_CODING_AGENT_SESSION_DIR",
  "SYPI_DEBUG",
  "SYPI_DUMP_PROMPT",
  "SYPI_HARDWARE_CURSOR",
  "SYPI_MOTION",
  "SYPI_OFFLINE",
  "SYPI_PACKAGE_DIR",
  "SYPI_PROFILE",
  "SYPI_STARTUP_BENCHMARK",
  "SYPI_TELEMETRY",
  "SYPI_TIMING",
  "TERM",
  "TERM_PROGRAM",
  "VISUAL",
] as const;

const DEBUG_ENVIRONMENT_KEY_SET = new Set<string>(DEBUG_ENVIRONMENT_KEYS);
const PROVIDER_ENVIRONMENT_SUFFIXES = ["_API_KEY", "_AUTH_TOKEN", "_TOKEN"] as const;

function isProviderEnvironmentKey(name: string): boolean {
  return PROVIDER_ENVIRONMENT_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

function compactValue(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
}

function environmentDisplayValue(name: string, value: string | undefined): DebugEnvironmentRow {
  if (value === undefined) {
    return {
      name,
      displayValue: "unset",
      detail:
        "not present in the current SyPi process; set it before launch when the flag is startup-only",
    };
  }
  if (looksLikeSecretKey(name) || looksSecret(value)) {
    return {
      name,
      displayValue: "set · masked",
      detail: "credential-shaped value hidden; only presence is reported",
    };
  }
  const compact = compactValue(value);
  return {
    name,
    displayValue: compact === "" ? "set · empty" : compact,
    detail: "read from the current SyPi process environment",
  };
}

/** Return the diagnostic environment allowlist without exposing credentials. */
export function debugEnvironmentRows(environment: DebugEnvironment): DebugEnvironmentRow[] {
  const names = new Set(
    Object.keys(environment).filter(
      (name) =>
        DEBUG_ENVIRONMENT_KEY_SET.has(name) ||
        name.startsWith("SYPI_") ||
        isProviderEnvironmentKey(name),
    ),
  );
  for (const name of DEBUG_ENVIRONMENT_KEYS) names.add(name);
  return [...names]
    .toSorted((left, right) => left.localeCompare(right))
    .map((name) => environmentDisplayValue(name, environment[name]));
}

class DebugValueComponent extends Container {
  readonly #picker: Picker<string>;

  constructor(title: string, value: string, detail: string | undefined, done: () => void) {
    super();
    this.addChild(new Text(theme.bold(theme.fg("accent", title)), 0, 0));
    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.fg("text", value), 0, 0));
    if (detail !== undefined && detail !== "") {
      this.addChild(new Spacer(1));
      this.addChild(new Text(theme.fg("muted", detail), 0, 0));
    }
    this.addChild(new Spacer(1));
    this.#picker = new Picker({
      items: [{ value: "back", label: "back", description: "return to the debug snapshot" }],
      selectedIndex: 0,
      maxVisibleRows: 1,
      theme: getSelectListTheme(),
      legend: false,
      onSelect: () => done(),
      onCancel: done,
    });
    this.addChild(this.#picker);
    this.addChild(new Spacer(1));
    this.addChild(debugLegend());
  }

  handleInput(data: string): void {
    this.#picker.handleInput(data);
  }
}

abstract class DebugSnapshotComponent extends Container {
  readonly #readRows: () => readonly DebugSnapshotRow[];
  readonly #title: string;
  readonly #description: string;
  #list: SettingsList | undefined;

  constructor(
    title: string,
    description: string,
    readRows: () => readonly DebugSnapshotRow[],
    done: () => void,
  ) {
    super();
    this.#readRows = readRows;
    this.#title = title;
    this.#description = description;
    this.rebuild(done);
  }

  handleInput(data: string): void {
    this.#list?.handleInput(data);
  }

  private rebuild(done: () => void): void {
    this.clear();
    this.addChild(new Text(theme.bold(theme.fg("accent", this.#title)), 0, 0));
    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.fg("muted", this.#description), 0, 0));
    this.addChild(new Spacer(1));

    const rows: SettingItem[] = [
      {
        id: "refresh",
        label: "refresh snapshot",
        description: "read the current process state again",
        currentValue: "refresh",
        values: ["refresh"],
        onChange: () => this.rebuild(done),
      },
      ...this.#readRows().map((row, index) => ({
        id: `value-${index}`,
        label: row.label,
        description: row.detail,
        currentValue: compactValue(row.value),
        submenu: (_currentValue: string, close: (selectedValue?: string) => void) =>
          new DebugValueComponent(row.label, row.value, row.detail, () => close()),
      })),
    ];

    this.#list = new SettingsList(rows, 10, getSettingsListTheme(), () => {}, done, {
      enableSearch: true,
    });
    this.addChild(this.#list);
    this.addChild(new Spacer(1));
    this.addChild(debugLegend());
  }
}

/** Focused view for one live diagnostic section. */
export class DebugSectionComponent extends DebugSnapshotComponent {
  constructor(
    title: string,
    description: string,
    section: () => DebugSnapshotSection | undefined,
    done: () => void,
  ) {
    super(title, description, () => section()?.rows ?? [], done);
  }
}

/** Searchable, masked view of launch-time and provider environment values. */
export class DebugEnvironmentComponent extends DebugSnapshotComponent {
  constructor(environment: () => DebugEnvironment, done: () => void) {
    super(
      "environment variables",
      "allowlisted process flags and provider-variable presence; secret-shaped values stay masked",
      () =>
        debugEnvironmentRows(environment()).map((row) => ({
          label: row.name,
          value: row.displayValue,
          detail: row.detail,
        })),
      done,
    );
  }
}

/** Searchable view of live process, session, terminal, and feature facts. */
export class DebugRuntimeComponent extends DebugSnapshotComponent {
  constructor(runtime: () => readonly DebugSnapshotSection[], done: () => void) {
    super(
      "runtime snapshot",
      "live facts from the current process; refresh after changing settings or switching models",
      () =>
        runtime().flatMap((section) =>
          section.rows.map((row) => ({
            label: `${section.title} · ${row.label}`,
            value: row.value,
            detail: row.detail,
          })),
        ),
      done,
    );
  }
}

/** Rerunnable pass/warn/fail checks for setup, auth, persistence, and the terminal. */
export class DebugHealthComponent extends DebugSnapshotComponent {
  constructor(readRows: () => readonly DebugSnapshotRow[], done: () => void) {
    super(
      "health check",
      "rerun safe checks for state, settings, trust, auth, persistence, resources, and the terminal",
      readRows,
      done,
    );
  }
}

/** Searchable, content-free timings from the most recent agent turn. */
export class DebugTraceComponent extends DebugSnapshotComponent {
  constructor(readRows: () => readonly DebugSnapshotRow[], done: () => void) {
    super(
      "last-turn trace",
      "bounded lifecycle timings with prompts, tool arguments, and tool results omitted",
      readRows,
      done,
    );
  }
}

/** Explain which profile, settings scope, environment flag, or default won. */
export class DebugProvenanceComponent extends DebugSnapshotComponent {
  constructor(readSections: () => readonly DebugSnapshotSection[], done: () => void) {
    super(
      "effective configuration",
      "inspect the winning source for model, behavior, resilience, and safety values",
      () =>
        readSections().flatMap((section) =>
          section.rows.map((row) => ({
            label: `${section.title} · ${row.label}`,
            value: row.value,
            detail: row.detail,
          })),
        ),
      done,
    );
  }
}

/** Render-width and terminal-layout probe with no session-content exposure. */
export class DebugRenderProbeComponent extends DebugSnapshotComponent {
  constructor(readRows: () => readonly DebugSnapshotRow[], done: () => void) {
    super(
      "render probe",
      "measure the current settings surface for visible-width overflow and terminal clipping",
      readRows,
      done,
    );
  }
}

/** Clipboard action for a report that excludes session messages and secrets. */
export class DebugCopyComponent extends Container {
  readonly #dialog: ConfirmDialog<"copy">;

  constructor(
    copyReport: () => Promise<boolean>,
    onNotice: DebugSettingsConfig["onNotice"],
    done: () => void,
  ) {
    super();
    this.#dialog = new ConfirmDialog({
      title: "copy safe report",
      message:
        "copy runtime, terminal, provider, and masked environment facts; session messages stay out",
      details: "send the safe report to the clipboard",
      severity: "permission",
      theme: DEBUG_MODAL_THEME,
      confirmValue: "copy",
      confirmLabel: "copy report",
      cancelLabel: "cancel",
      defaultAction: "cancel",
      onResult: (result) => {
        if (result.action === "confirm") {
          void copyReport()
            .then((verified) =>
              onNotice(
                verified
                  ? "debug: copied safe report to clipboard"
                  : "debug: sent safe report to terminal clipboard",
                "info",
              ),
            )
            .catch((error: unknown) =>
              onNotice(error instanceof Error ? error.message : String(error), "error"),
            );
        }
        done();
      },
    });
    this.addChild(this.#dialog);
  }

  handleInput(data: string): void {
    this.#dialog.handleInput(data);
  }
}

/** Confirmation surface for the full terminal/session debug capture. */
export class DebugLogComponent extends Container {
  readonly #dialog: ConfirmDialog<"write">;

  constructor(writeLog: () => string, onNotice: DebugSettingsConfig["onNotice"], done: () => void) {
    super();
    this.#dialog = new ConfirmDialog({
      title: "write debug log",
      message:
        "captures terminal dimensions, rendered line widths, runtime facts, safe environment flags, and session messages when debug mode is on",
      details: "save the report to the SyPi state directory",
      severity: "permission",
      theme: DEBUG_MODAL_THEME,
      confirmValue: "write",
      confirmLabel: "write capture",
      cancelLabel: "cancel",
      defaultAction: "cancel",
      onResult: (result) => {
        if (result.action === "confirm") {
          try {
            const path = writeLog();
            onNotice(`debug: wrote log to ${path}`, "info");
          } catch (error: unknown) {
            onNotice(error instanceof Error ? error.message : String(error), "error");
          }
        }
        done();
      },
    });
    this.addChild(this.#dialog);
  }

  handleInput(data: string): void {
    this.#dialog.handleInput(data);
  }
}
