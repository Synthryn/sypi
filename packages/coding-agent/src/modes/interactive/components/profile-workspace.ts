import {
  type Component,
  type RenderContext,
  type SelectList,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import {
  isProfileName,
  listProfileNames,
  readProfileDocument,
  retireProfileDocument,
  setActiveProfile,
} from "../../../core/profile.ts";
import {
  ProfileRepairComponent,
  ProfileSettingsComponent,
  type ProfileSettingsEditorOptions,
} from "./profile-settings.ts";
import {
  makeProfileActionList,
  commitProfileName,
  createProfileFromSource,
  makeProfileDeleteList,
  makeProfilePicker,
  makeProfileStartingPointList,
  renderProfileWorkspace,
  type ProfileWorkspaceFields,
  type ProfileWorkspaceFocus,
  type ProfileWorkspaceNameMode,
  type ProfileWorkspaceScene,
} from "./profile-workspace-view.ts";
export interface ProfileWorkspaceOptions {
  readonly agentDir: string;
  readonly activeProfile: () => string;
  readonly globalProfile?: () => string | undefined;
  readonly projectPinnedProfile?: () => string | undefined;
  readonly setProjectProfile?: (name: string) => void;
  readonly onUse: (name: string) => void | Promise<void>;
  readonly onProfileSettingsChanged?: (name: string) => void | Promise<void>;
  readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  readonly onClose: () => void;
  readonly onFocusCategories?: () => void;
  readonly onSearch?: () => void;
  readonly editor?: ProfileSettingsEditorOptions;
  readonly now?: () => Date;
}

export class ProfileWorkspaceComponent implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") this.handleInput(event.data);
    },
  };
  private readonly now: () => Date;
  private readonly options: ProfileWorkspaceOptions;
  private scene: ProfileWorkspaceScene = "browse";
  private focus: ProfileWorkspaceFocus = "profiles";
  private selected: string | undefined;
  private nameInput = "";
  private nameMode: ProfileWorkspaceNameMode = "create";
  private creationSource: string | undefined;
  private usePending = false;
  private fields: ProfileWorkspaceFields | undefined;
  private sourceList: SelectList | undefined;
  private deleteList: SelectList | undefined;
  private list: SelectList;
  private actionList: SelectList | undefined;

  constructor(options: ProfileWorkspaceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.selected = options.activeProfile();
    this.list = this.createPicker(this.selected);
    this.actionList = this.createActionList();
  }
  invalidate(): void {
    if (this.scene === "fields") {
      this.fields?.invalidate();
      return;
    }
    if (this.scene === "delete") {
      this.deleteList?.invalidate();
      return;
    }
    if (this.scene === "source") {
      this.sourceList?.invalidate();
      return;
    }
    this.list.invalidate();
    this.actionList?.invalidate();
  }
  render(width: number, context?: RenderContext): string[] {
    return renderProfileWorkspace(
      {
        scene: this.scene,
        focus: this.focus,
        selected: this.selected,
        nameInput: this.nameInput,
        nameMode: this.nameMode,
        creationSource: this.creationSource,
        activeProfile: this.options.activeProfile(),
        globalProfile: this.globalProfile(),
        projectPinnedProfile: this.projectPinnedProfile(),
        agentDir: this.options.agentDir,
        list: this.list,
        actionList: this.actionList,
        sourceList: this.sourceList,
        deleteList: this.deleteList,
        fields: this.fields,
        profileNames: this.profileNames(),
        isStored: (name) => this.isStored(name),
        profileStatus: (name) => this.profileStatus(name),
      },
      width,
      context,
    );
  }
  isCapturingInput(): boolean {
    return true;
  }
  handleInput(data: string): void {
    if (this.scene === "name") {
      this.handleNameInput(data);
      return;
    }
    if (this.scene === "source") {
      this.sourceList?.handleInput(data);
      return;
    }
    if (this.scene === "delete") {
      this.deleteList?.handleInput(data);
      return;
    }
    if (this.scene === "fields") {
      if (this.handlePaneNavigation(data)) return;
      this.fields?.handleInput(data);
      return;
    }
    if (this.handlePaneNavigation(data)) return;
    if (data === "/") {
      this.options.onSearch?.();
      return;
    }
    if (data === "?") {
      this.options.onNotice(
        "profiles: enter use · e edit · n new · d duplicate · r rename · x delete · g global default · ? help",
        "info",
      );
      return;
    }
    if (this.focus === "actions") {
      this.actionList?.handleInput(data);
      return;
    }
    switch (data) {
      case "e":
        this.openFields(this.selected);
        return;
      case "n":
        this.beginName("create");
        return;
      case "d":
        this.beginName("duplicate", this.selected);
        return;
      case "r":
        this.beginName("rename", this.selected);
        return;
      case "x":
        this.beginDelete(this.selected);
        return;
      case "g":
        void this.setGlobalDefault(this.selected);
        return;
      default:
        this.list.handleInput(data);
    }
  }

  setMaxVisible(rows: number): void {
    this.list.setMaxVisible(rows);
    this.actionList?.setMaxVisible(Math.min(8, rows));
    for (const list of [this.deleteList, this.sourceList, this.fields]) list?.setMaxVisible(rows);
  }
  openField(path: string): void {
    const name = this.options.activeProfile();
    this.openFields(name, path);
  }

  private handlePaneNavigation(data: string): boolean {
    if (data === "\t") {
      if (this.focus === "profiles") this.focus = "actions";
      else this.options.onFocusCategories?.();
      return true;
    }
    if (data === "\u001b[Z" || data === "\u001b[D") {
      if (this.focus === "actions") this.focus = "profiles";
      else this.options.onFocusCategories?.();
      return true;
    }
    if (data === "\u001b[C" && this.focus === "profiles") {
      this.focus = "actions";
      return true;
    }
    return false;
  }

  private profileNames(): string[] {
    const names = listProfileNames(this.options.agentDir);
    const pinned = this.options.projectPinnedProfile?.();
    if (pinned !== undefined && isProfileName(pinned) && !names.includes(pinned)) {
      return [...names, pinned].toSorted();
    }
    return names;
  }

  private globalProfile(): string | undefined {
    return this.options.globalProfile?.();
  }
  private projectPinnedProfile(): string | undefined {
    return this.options.projectPinnedProfile?.();
  }
  private isStored(name: string): boolean {
    return listProfileNames(this.options.agentDir).includes(name);
  }

  private profileStatus(name: string): string {
    const labels: string[] = [];
    if (name === this.options.activeProfile()) labels.push("active here");
    if (name === this.globalProfile()) labels.push("global default");
    if (name === this.projectPinnedProfile()) labels.push("project pin");
    if (readProfileDocument(this.options.agentDir, name) === undefined) {
      labels.push(this.isStored(name) ? "unreadable" : "missing");
    }
    return labels.join(" · ");
  }

  private createPicker(preferred?: string): SelectList {
    return makeProfilePicker({
      names: this.profileNames(),
      selected: preferred,
      activeProfile: this.options.activeProfile(),
      readProfile: (name) => readProfileDocument(this.options.agentDir, name),
      isStored: (name) => this.isStored(name),
      profileStatus: (name) => this.profileStatus(name),
      onSelectionChange: (name) => {
        this.selected = name;
        this.actionList = this.createActionList();
      },
      onUse: (name) => this.useProfile(name),
      onClose: () => this.options.onClose(),
    });
  }

  private createActionList(): SelectList | undefined {
    return makeProfileActionList({
      selected: this.selected,
      names: this.profileNames(),
      activeProfile: this.options.activeProfile(),
      readProfile: (name) => readProfileDocument(this.options.agentDir, name),
      isStored: (name) => this.isStored(name),
      onAction: (action) => this.openAction(action),
      onCancel: () => {
        this.focus = "profiles";
      },
    });
  }

  private openAction(action: string): void {
    switch (action) {
      case "use":
        void this.useProfile(this.selected);
        return;
      case "edit":
        this.openFields(this.selected);
        return;
      case "repair":
        this.openRepair(this.selected);
        return;
      case "prompt":
        this.openFields(this.selected, "prompt.custom");
        return;
      case "duplicate":
        this.beginName("duplicate", this.selected);
        return;
      case "rename":
        this.beginName("rename", this.selected);
        return;
      case "delete":
        this.beginDelete(this.selected);
        return;
      case "global":
        void this.setGlobalDefault(this.selected);
        return;
      case "new":
        this.beginName("create");
    }
  }

  private openFields(name: string | undefined, initialFieldPath?: string): void {
    if (name === undefined) return;
    if (readProfileDocument(this.options.agentDir, name) === undefined) {
      this.options.onNotice(`profile: cannot edit ${name}; document is unreadable`, "error");
      return;
    }
    this.selected = name;
    this.scene = "fields";
    this.focus = "fields";
    this.fields = new ProfileSettingsComponent({
      agentDir: this.options.agentDir,
      name,
      ...(initialFieldPath === undefined ? {} : { initialFieldPath }),
      ...(this.options.editor === undefined ? {} : { editor: this.options.editor }),
      onNotice: this.options.onNotice,
      onClose: () => this.showPicker(name),
      onSaved:
        this.options.onProfileSettingsChanged === undefined
          ? undefined
          : (profileName) =>
              profileName === this.options.activeProfile()
                ? this.options.onProfileSettingsChanged?.(profileName)
                : undefined,
    });
  }

  private openRepair(name: string | undefined): void {
    if (name === undefined || !this.isStored(name)) return;
    if (readProfileDocument(this.options.agentDir, name) !== undefined) {
      this.options.onNotice(`profile: ${name} is readable; use edit settings instead`, "info");
      return;
    }
    this.selected = name;
    this.scene = "fields";
    this.focus = "fields";
    this.fields = new ProfileRepairComponent({
      agentDir: this.options.agentDir,
      name,
      onNotice: this.options.onNotice,
      onClose: () => this.showPicker(name),
      now: this.now,
    });
  }

  private beginName(mode: ProfileWorkspaceNameMode, source?: string): void {
    if (mode !== "create" && source === undefined) return;
    if (
      mode === "duplicate" &&
      readProfileDocument(this.options.agentDir, source ?? "") === undefined
    ) {
      this.options.onNotice(`profile: cannot duplicate ${source}; document is unreadable`, "error");
      return;
    }
    this.scene = "name";
    this.focus = "fields";
    this.nameMode = mode;
    this.creationSource = source;
    this.nameInput =
      mode === "duplicate" && source !== undefined
        ? nextProfileName(source, this.profileNames())
        : mode === "rename" && source !== undefined
          ? source
          : "";
  }

  private handleNameInput(data: string): void {
    if (data === "\u001b") {
      this.showPicker(this.creationSource);
      return;
    }
    if (data === "\r" || data === "\n") {
      this.commitName();
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.nameInput = Array.from(this.nameInput).slice(0, -1).join("");
      return;
    }
    if (/^[A-Za-z0-9._-]$/u.test(data) && this.nameInput.length < 48)
      this.nameInput = `${this.nameInput}${data}`;
  }

  private commitName(): void {
    const name = this.nameInput.trim();
    const source = this.creationSource;
    commitProfileName({
      agentDir: this.options.agentDir,
      name,
      source,
      mode: this.nameMode,
      existingNames: this.profileNames(),
      projectPinnedProfile: this.projectPinnedProfile(),
      setProjectProfile: (profileName) => this.setProjectProfile(profileName),
      onNotice: this.options.onNotice,
      onRename: (profileName) => {
        this.selected = profileName;
        this.showPicker(profileName);
      },
      onDuplicate: (profileName) => {
        this.selected = profileName;
        this.openFields(profileName);
      },
      onCreate: (profileName) => {
        this.sourceList = makeProfileStartingPointList({
          agentDir: this.options.agentDir,
          name: profileName,
          selected: this.selected,
          activeProfile: this.options.activeProfile(),
          globalProfile: this.globalProfile(),
          onSelect: (sourceName) =>
            createProfileFromSource({
              agentDir: this.options.agentDir,
              name: profileName,
              source: sourceName,
              onNotice: this.options.onNotice,
              onDone: (createdName) => {
                this.selected = createdName;
                this.sourceList = undefined;
                this.openFields(createdName);
              },
            }),
          onCancel: () => {
            this.scene = "name";
            this.sourceList = undefined;
          },
        });
        this.scene = "source";
      },
    });
  }

  private beginDelete(name: string | undefined): void {
    if (name === undefined) return;
    const storedNames = listProfileNames(this.options.agentDir);
    if (!this.isStored(name)) {
      this.options.onNotice(`profile: cannot delete ${name}; profile file is missing`, "error");
      return;
    }
    if (storedNames.length <= 1) {
      this.options.onNotice("profile: cannot delete the last profile", "warning");
      return;
    }
    this.selected = name;
    this.deleteList = makeProfileDeleteList({
      name,
      storedNames,
      activeProfile: this.options.activeProfile(),
      globalProfile: this.globalProfile(),
      projectPinnedProfile: this.projectPinnedProfile(),
      onDelete: (successor) => void this.deleteSelected(successor),
      onCancel: () => this.showPicker(name),
    });
    this.scene = "delete";
    this.focus = "fields";
  }

  private async deleteSelected(successor?: string): Promise<void> {
    const name = this.selected;
    if (name === undefined) return;
    const storedNames = listProfileNames(this.options.agentDir);
    if (storedNames.length <= 1) {
      this.options.onNotice("profile: cannot delete the last profile", "warning");
      this.showPicker(name);
      return;
    }
    const global = name === this.globalProfile();
    const pinned = name === this.projectPinnedProfile();
    const active = name === this.options.activeProfile();
    if ((global || pinned || active) && successor === undefined) {
      this.options.onNotice("profile: choose a successor before deleting this profile", "warning");
      return;
    }
    if (successor !== undefined && (!isProfileName(successor) || successor === name)) {
      this.options.onNotice("profile: choose a different stored profile as successor", "warning");
      return;
    }
    let changedGlobal = false;
    let changedProject = false;
    try {
      if (successor !== undefined && pinned) {
        this.setProjectProfile(successor);
        changedProject = true;
      }
      if (successor !== undefined && global) {
        setActiveProfile(this.options.agentDir, successor);
        changedGlobal = true;
      }
      const backup = retireProfileDocument(
        this.options.agentDir,
        name,
        this.now().toISOString().replaceAll(/[:.]/gu, "-"),
      );
      if (active && successor !== undefined) await this.options.onUse(successor);
      this.selected = successor;
      this.options.onNotice(`profile: deleted ${name} - backed up to ${backup}`, "info");
      this.showPicker(successor);
    } catch (error: unknown) {
      if (changedProject) {
        try {
          this.setProjectProfile(name);
        } catch (restoreError: unknown) {
          this.options.onNotice(
            `profile: could not restore project pin: ${
              restoreError instanceof Error ? restoreError.message : String(restoreError)
            }`,
            "warning",
          );
        }
      }
      if (changedGlobal) {
        try {
          setActiveProfile(this.options.agentDir, name);
        } catch (restoreError: unknown) {
          this.options.onNotice(
            `profile: could not restore global default: ${
              restoreError instanceof Error ? restoreError.message : String(restoreError)
            }`,
            "warning",
          );
        }
      }
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
    }
  }

  private async useProfile(name: string | undefined): Promise<void> {
    if (name === undefined || this.usePending) return;
    if (readProfileDocument(this.options.agentDir, name) === undefined) {
      this.options.onNotice(`profile: cannot use ${name}; document is unreadable`, "error");
      return;
    }
    this.usePending = true;
    try {
      const pinned = this.projectPinnedProfile();
      if (pinned !== undefined) this.setProjectProfile(name);
      else setActiveProfile(this.options.agentDir, name);
      this.options.onNotice(`profile: applying ${name}`, "info");
      await this.options.onUse(name);
      const effective = this.options.activeProfile();
      if (effective === name) this.options.onNotice(`profile: ${name} active here`, "info");
      else
        this.options.onNotice(
          `profile: global default ${name} saved; project pin keeps ${effective} active here`,
          "warning",
        );
      this.showPicker(name);
    } catch (error: unknown) {
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
    } finally {
      this.usePending = false;
    }
  }

  private async setGlobalDefault(name: string | undefined): Promise<void> {
    if (name === undefined) return;
    if (readProfileDocument(this.options.agentDir, name) === undefined) {
      this.options.onNotice(
        `profile: cannot set ${name} as global default; document is unreadable`,
        "error",
      );
      return;
    }
    try {
      setActiveProfile(this.options.agentDir, name);
      if (name === this.options.activeProfile()) await this.options.onUse(name);
      const hasProjectPin = this.projectPinnedProfile() !== undefined;
      this.options.onNotice(
        hasProjectPin
          ? `profile: global default ${name} saved; project pin still wins`
          : `profile: global default ${name}`,
        hasProjectPin ? "warning" : "info",
      );
      this.showPicker(name);
    } catch (error: unknown) {
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
    }
  }

  private setProjectProfile(name: string): void {
    if (this.options.setProjectProfile === undefined)
      throw new Error("profile: trusted project pin cannot be updated from this Settings host");
    this.options.setProjectProfile(name);
  }

  private showPicker(preferred?: string): void {
    this.scene = "browse";
    this.focus = "profiles";
    this.fields = undefined;
    this.sourceList = undefined;
    this.deleteList = undefined;
    if (preferred !== undefined) this.selected = preferred;
    this.list = this.createPicker(this.selected);
    this.actionList = this.createActionList();
  }
}

function nextProfileName(base: string, names: readonly string[]): string {
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base}-${index}`;
    if (!names.includes(candidate) && isProfileName(candidate)) return candidate;
  }
  throw new Error(`could not find an available duplicate name for ${base}`);
}
