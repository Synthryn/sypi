import type { FirstRunDefaults } from "./first-run.ts";
import { deepMergeSettings, migrateSettings } from "./settings-migrations.ts";
import {
  tryLoadFromStorage,
  type SettingsScope,
  type SettingsStorage,
} from "./settings-storage.ts";
import { needsFirstRunRepair } from "./settings-manager-validation.ts";
import type { Settings } from "./settings-types.ts";

export interface SettingsError {
  scope: SettingsScope;
  error: Error;
}

export interface SettingsManagerStorageOptions {
  storage: SettingsStorage;
  initialGlobal: Settings;
  initialProject: Settings;
  globalLoadError: Error | null;
  projectLoadError: Error | null;
  initialErrors: readonly SettingsError[];
  projectTrusted: boolean;
  firstRunDefaults: FirstRunDefaults;
  globalSettingsSnapshot: string | undefined;
}

function cloneSettingsDocument(document: Readonly<Record<string, unknown>>): Settings {
  return structuredClone(document) as Settings;
}

export function loadSettingsManagerStorage(
  storage: SettingsStorage,
  projectTrusted: boolean,
  firstRunDefaults: FirstRunDefaults,
): SettingsManagerStorageOptions {
  const globalLoad = tryLoadFromStorage(storage, "global");
  const projectLoad = tryLoadFromStorage(storage, "project", projectTrusted);
  const initialErrors: SettingsError[] = [];
  if (globalLoad.error) {
    initialErrors.push({ scope: "global", error: globalLoad.error });
  }
  if (projectLoad.error) {
    initialErrors.push({ scope: "project", error: projectLoad.error });
  }

  return {
    storage,
    initialGlobal: globalLoad.settings,
    initialProject: projectLoad.settings,
    globalLoadError: globalLoad.error,
    projectLoadError: projectLoad.error,
    initialErrors,
    projectTrusted,
    firstRunDefaults,
    globalSettingsSnapshot: globalLoad.snapshot,
  };
}

export class SettingsManagerStorage {
  protected readonly storage: SettingsStorage;
  protected globalSettings: Settings;
  protected projectSettings: Settings;
  protected settings: Settings;
  protected projectTrusted: boolean;
  protected modifiedFields = new Set<keyof Settings>();
  protected modifiedNestedFields = new Map<keyof Settings, Set<string>>();
  protected modifiedProjectFields = new Set<keyof Settings>();
  protected modifiedProjectNestedFields = new Map<keyof Settings, Set<string>>();
  protected globalSettingsLoadError: Error | null;
  protected firstRunRepairSnapshot: string | undefined;
  protected projectSettingsLoadError: Error | null;
  protected writeQueue: Promise<void> = Promise.resolve();
  protected errors: SettingsError[];
  protected readonly firstRunDefaults: FirstRunDefaults;

  protected constructor(options: SettingsManagerStorageOptions) {
    this.storage = options.storage;
    this.globalSettings = options.initialGlobal;
    this.projectSettings = options.initialProject;
    this.projectTrusted = options.projectTrusted;
    this.globalSettingsLoadError = options.globalLoadError;
    this.firstRunRepairSnapshot = needsFirstRunRepair(
      this.globalSettings,
      this.globalSettingsLoadError,
    )
      ? options.globalSettingsSnapshot
      : undefined;
    this.projectSettingsLoadError = options.projectLoadError;
    this.errors = [...options.initialErrors];
    this.firstRunDefaults = options.firstRunDefaults;
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
  }

  getGlobalSettings(): Settings {
    return structuredClone(this.globalSettings);
  }

  getProjectSettings(): Settings {
    return structuredClone(this.projectSettings);
  }

  /** Replace the complete global document from a validated JSON object editor. */
  replaceGlobalSettings(document: Readonly<Record<string, unknown>>): void {
    if (this.globalSettingsLoadError) {
      throw new Error(
        "settings: global settings are malformed; repair the file before replacing it",
      );
    }
    const snapshot = cloneSettingsDocument(document);
    this.globalSettings = snapshot;
    this.modifiedFields.clear();
    this.modifiedNestedFields.clear();
    this.refreshMergedSettings();
    this.enqueueWrite("global", () => {
      this.storage.withLock("global", () => JSON.stringify(snapshot, null, 2));
    });
  }

  /** Replace the complete trusted project document from a JSON object editor. */
  replaceProjectSettings(document: Readonly<Record<string, unknown>>): void {
    this.assertProjectTrustedForWrite();
    if (this.projectSettingsLoadError) {
      throw new Error(
        "settings: project settings are malformed; repair the file before replacing it",
      );
    }
    const snapshot = cloneSettingsDocument(document);
    this.projectSettings = snapshot;
    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();
    this.refreshMergedSettings();
    this.enqueueWrite("project", () => {
      this.storage.withLock("project", () => JSON.stringify(snapshot, null, 2));
    });
  }

  isProjectTrusted(): boolean {
    return this.projectTrusted;
  }

  setProjectTrusted(trusted: boolean): void {
    if (this.projectTrusted === trusted) {
      return;
    }

    this.projectTrusted = trusted;
    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();

    if (!trusted) {
      this.projectSettings = {};
      this.projectSettingsLoadError = null;
      this.refreshMergedSettings();
      return;
    }

    const projectLoad = tryLoadFromStorage(this.storage, "project", trusted);
    this.projectSettings = projectLoad.settings;
    this.projectSettingsLoadError = projectLoad.error;
    if (projectLoad.error) {
      this.recordError("project", projectLoad.error);
    }
    this.refreshMergedSettings();
  }

  async reload(): Promise<void> {
    await this.writeQueue;
    const globalLoad = tryLoadFromStorage(this.storage, "global");
    if (!globalLoad.error) {
      this.globalSettings = globalLoad.settings;
      this.globalSettingsLoadError = null;
    } else {
      this.globalSettingsLoadError = globalLoad.error;
      this.recordError("global", globalLoad.error);
    }
    this.firstRunRepairSnapshot = needsFirstRunRepair(
      this.globalSettings,
      this.globalSettingsLoadError,
    )
      ? globalLoad.snapshot
      : undefined;

    this.modifiedFields.clear();
    this.modifiedNestedFields.clear();
    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();

    const projectLoad = tryLoadFromStorage(this.storage, "project", this.projectTrusted);
    if (!projectLoad.error) {
      this.projectSettings = projectLoad.settings;
      this.projectSettingsLoadError = null;
    } else {
      this.projectSettingsLoadError = projectLoad.error;
      this.recordError("project", projectLoad.error);
    }

    this.refreshMergedSettings();
  }

  applyOverrides(overrides: Partial<Settings>): void {
    this.settings = deepMergeSettings(this.settings, overrides);
  }

  protected markModified(field: keyof Settings, nestedKey?: string): void {
    this.modifiedFields.add(field);
    if (nestedKey) {
      const nested = this.modifiedNestedFields.get(field) ?? new Set<string>();
      nested.add(nestedKey);
      this.modifiedNestedFields.set(field, nested);
    }
  }

  protected markProjectModified(field: keyof Settings, nestedKey?: string): void {
    this.modifiedProjectFields.add(field);
    if (nestedKey) {
      const nested = this.modifiedProjectNestedFields.get(field) ?? new Set<string>();
      nested.add(nestedKey);
      this.modifiedProjectNestedFields.set(field, nested);
    }
  }

  protected assertProjectTrustedForWrite(): void {
    if (!this.projectTrusted) {
      throw new Error("settings: project is not trusted; refusing to write project settings");
    }
  }

  protected recordError(scope: SettingsScope, error: unknown): void {
    const normalizedError = error instanceof Error ? error : new Error(String(error));
    this.errors.push({ scope, error: normalizedError });
  }

  private clearModifiedScope(scope: SettingsScope): void {
    if (scope === "global") {
      this.modifiedFields.clear();
      this.modifiedNestedFields.clear();
      return;
    }

    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();
  }

  private enqueueWrite(scope: SettingsScope, task: () => void): void {
    this.writeQueue = this.writeQueue
      .then(() => this.runWriteTask(scope, task))
      .catch((error) => {
        this.recordError(scope, error);
      });
  }

  private async runWriteTask(scope: SettingsScope, task: () => void): Promise<void> {
    if (scope === "project") {
      this.assertProjectTrustedForWrite();
    }
    task();
    this.clearModifiedScope(scope);
  }

  private cloneModifiedNestedFields(
    source: Map<keyof Settings, Set<string>>,
  ): Map<keyof Settings, Set<string>> {
    const snapshot = new Map<keyof Settings, Set<string>>();
    for (const [key, value] of source.entries()) {
      snapshot.set(key, new Set(value));
    }
    return snapshot;
  }

  private persistScopedSettings(
    scope: SettingsScope,
    snapshotSettings: Settings,
    modifiedFields: Set<keyof Settings>,
    modifiedNestedFields: Map<keyof Settings, Set<string>>,
  ): void {
    this.storage.withLock(scope, (current) => {
      const currentFileSettings = current
        ? migrateSettings(JSON.parse(current) as Record<string, unknown>)
        : {};
      const mergedSettings: Settings = { ...currentFileSettings };
      for (const field of modifiedFields) {
        const value = snapshotSettings[field];
        const nestedModified = modifiedNestedFields.get(field);
        if (nestedModified !== undefined && typeof value === "object" && value !== null) {
          const baseNested = (currentFileSettings[field] as Record<string, unknown>) ?? {};
          const inMemoryNested = value as Record<string, unknown>;
          const mergedNested = { ...baseNested };
          for (const nestedKey of nestedModified) {
            mergedNested[nestedKey] = inMemoryNested[nestedKey];
          }
          (mergedSettings as Record<string, unknown>)[field] = mergedNested;
        } else {
          (mergedSettings as Record<string, unknown>)[field] = value;
        }
      }

      return JSON.stringify(mergedSettings, null, 2);
    });
  }

  protected refreshMergedSettings(): void {
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
  }

  protected save(): void {
    this.refreshMergedSettings();

    if (this.globalSettingsLoadError) {
      return;
    }

    const snapshotGlobalSettings = structuredClone(this.globalSettings);
    const modifiedFields = new Set(this.modifiedFields);
    const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedNestedFields);

    this.enqueueWrite("global", () => {
      this.persistScopedSettings(
        "global",
        snapshotGlobalSettings,
        modifiedFields,
        modifiedNestedFields,
      );
    });
  }

  protected saveProjectSettings(settings: Settings): void {
    this.assertProjectTrustedForWrite();
    this.projectSettings = structuredClone(settings);
    this.refreshMergedSettings();

    if (this.projectSettingsLoadError) {
      return;
    }

    const snapshotProjectSettings = structuredClone(this.projectSettings);
    const modifiedFields = new Set(this.modifiedProjectFields);
    const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedProjectNestedFields);
    this.enqueueWrite("project", () => {
      this.persistScopedSettings(
        "project",
        snapshotProjectSettings,
        modifiedFields,
        modifiedNestedFields,
      );
    });
  }

  protected updateProjectSettings(
    field: keyof Settings,
    update: (settings: Settings) => void,
  ): void {
    this.assertProjectTrustedForWrite();
    const projectSettings = structuredClone(this.projectSettings);
    update(projectSettings);
    this.markProjectModified(field);
    this.saveProjectSettings(projectSettings);
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  drainErrors(): SettingsError[] {
    const drained = [...this.errors];
    this.errors = [];
    return drained;
  }

  /** Read settings load and write errors without consuming them. */
  getSettingsErrors(): readonly SettingsError[] {
    return this.errors.map(({ scope, error }) => ({ scope, error }));
  }
}
