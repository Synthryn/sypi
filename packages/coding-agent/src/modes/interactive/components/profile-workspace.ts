import {
	type Component,
	type RenderContext,
	SelectList,
	type SelectItem,
	type TuiInputEvent,
	type TuiInputLayer,
} from "@synthryn/sypi-tui";
import {
	isProfileName,
	listProfileNames,
	readProfileDocument,
	retireProfileDocument,
	setActiveProfile,
	writeProfileDocument,
} from "../../../core/profile.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";

const NEW_PROFILE = "__new_profile__";
const DELETE_PROFILE = "__delete_profile__";
const CANCEL = "__cancel__";
const PROFILE_LIST_ROWS = 10;

type ProfileScene = "picker" | "editor" | "create" | "delete";

export interface ProfileWorkspaceOptions {
	readonly agentDir: string;
	readonly activeProfile: () => string;
	readonly onUse: (name: string) => void | Promise<void>;
	readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
	readonly onClose: () => void;
	readonly now?: () => Date;
}

/**
 * Settings-owned profile picker and lifecycle editor. It deliberately keeps
 * navigation in this component: no profile action opens a second board.
 */
export class ProfileWorkspaceComponent implements Component {
	readonly inputLayer: TuiInputLayer = {
		pointerPolicy: "full",
		handleInput: (event) => this.handleTuiInput(event),
	};
	private readonly now: () => Date;
	private readonly options: ProfileWorkspaceOptions;
	private scene: ProfileScene = "picker";
	private selected: string | undefined;
	private nameInput = "";
	private usePending = false;
	private list: SelectList;

	constructor(options: ProfileWorkspaceOptions) {
		this.options = options;
		this.now = options.now ?? (() => new Date());
		this.list = this.makePicker();
	}

	invalidate(): void {
		this.list.invalidate();
	}

	render(width: number, context?: RenderContext): string[] {
		const header = this.header();
		if (this.scene === "create") {
			return [
				theme.bold(theme.fg("accent", "profiles · new")),
				theme.fg("muted", "type a name; enter create; esc back"),
				theme.fg("text", `> ${this.nameInput}`),
			];
		}
		const listLines = this.list.render(width, context?.offset(header.length));
		return [...header, ...listLines];
	}

	handleInput(data: string): void {
		if (this.scene === "create") {
			this.handleNameInput(data);
			return;
		}
		this.list.handleInput(data);
	}

	private handleTuiInput(event: TuiInputEvent): void {
		if (event.type === "key") this.handleInput(event.data);
	}

	private header(): string[] {
		switch (this.scene) {
			case "picker":
				return [
					theme.bold(theme.fg("accent", "profiles")),
					theme.fg("muted", "enter or click open  esc settings"),
				];
			case "editor":
				return [
					theme.bold(theme.fg("accent", `profile · ${this.selected ?? "unknown"}`)),
					theme.fg("muted", "enter or click choose  esc profiles"),
				];
			case "delete":
				return [
					theme.bold(theme.fg("warning", `delete ${this.selected ?? "profile"}?`)),
					theme.fg("muted", "the profile is retained as a timestamped backup"),
				];
			case "create":
				return [];
		}
	}

	private makePicker(): SelectList {
		const names = listProfileNames(this.options.agentDir);
		const active = this.options.activeProfile();
		const list = new SelectList(
			[
				...names.map((name) => ({
					value: name,
					label: name === active ? `${name} (active)` : name,
					description: profileDescription(readProfileDocument(this.options.agentDir, name)),
				})),
				{ value: NEW_PROFILE, label: "new profile", description: "create a named profile" },
			],
			PROFILE_LIST_ROWS,
			getSelectListTheme(),
		);
		const activeIndex = names.indexOf(active);
		if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
		list.onSelect = (item) => this.openPickerItem(item.value);
		list.onCancel = () => this.options.onClose();
		return list;
	}

	private makeEditor(): SelectList {
		const name = this.selected;
		const list = new SelectList(
			[
				{ value: "use", label: "use this profile", description: "apply it to this session" },
				{ value: "duplicate", label: "duplicate", description: "create a copy and open it" },
				{ value: "delete", label: "delete", description: "move it to a timestamped backup" },
				{ value: "back", label: "back to profiles", description: "leave this editor" },
			],
			PROFILE_LIST_ROWS,
			getSelectListTheme(),
		);
		list.onSelect = (item) => this.openEditorItem(item.value, name);
		list.onCancel = () => this.showPicker();
		return list;
	}

	private makeDeleteConfirmation(): SelectList {
		const list = new SelectList(
			[
				{ value: DELETE_PROFILE, label: "delete profile", description: "move it to backup" },
				{ value: CANCEL, label: "cancel", description: "keep this profile" },
			],
			2,
			getSelectListTheme(),
		);
		list.onSelect = (item) => {
			if (item.value === DELETE_PROFILE) this.deleteSelected();
			else this.showEditor();
		};
		list.onCancel = () => this.showEditor();
		return list;
	}

	private openPickerItem(value: string): void {
		if (value === NEW_PROFILE) {
			this.scene = "create";
			this.nameInput = "";
			return;
		}
		this.selected = value;
		this.showEditor();
	}

	private openEditorItem(value: string, name: string | undefined): void {
		if (name === undefined) return;
		if (value === "use") {
			void this.useProfile(name);
			return;
		}
		if (value === "duplicate") {
			const copy = nextProfileName(name, listProfileNames(this.options.agentDir));
			const body = readProfileDocument(this.options.agentDir, name);
			if (body === undefined) return;
			writeProfileDocument(this.options.agentDir, copy, body);
			this.selected = copy;
			this.options.onNotice(`profile: duplicated ${name} to ${copy}`, "info");
			this.showEditor();
			return;
		}
		if (value === "delete") {
			this.scene = "delete";
			this.list = this.makeDeleteConfirmation();
			return;
		}
		this.showPicker();
	}

	private handleNameInput(data: string): void {
		if (data === "\u001b") {
			this.showPicker();
			return;
		}
		if (data === "\r" || data === "\n") {
			const name = this.nameInput.trim();
			const existing = listProfileNames(this.options.agentDir);
			if (!isProfileName(name) || existing.includes(name)) {
				this.options.onNotice("profile: use a unique name with letters, digits, dot, dash, or underscore", "warning");
				return;
			}
			writeProfileDocument(this.options.agentDir, name, {});
			this.selected = name;
			this.options.onNotice(`profile: created ${name}`, "info");
			this.showEditor();
			return;
		}
		if (data === "\u007f" || data === "\b") {
			this.nameInput = [...this.nameInput].slice(0, -1).join("");
			return;
		}
		if (/^[A-Za-z0-9._-]$/u.test(data) && this.nameInput.length < 48) this.nameInput += data;
	}

	private deleteSelected(): void {
		const name = this.selected;
		if (name === undefined) return;
		if (name === this.options.activeProfile()) {
			this.options.onNotice("profile: switch to a different profile before deleting this one", "warning");
			this.showEditor();
			return;
		}
		const names = listProfileNames(this.options.agentDir);
		if (names.length <= 1) {
			this.options.onNotice("profile: cannot delete the last profile", "warning");
			this.showEditor();
			return;
		}
		try {
			const backup = retireProfileDocument(this.options.agentDir, name, this.now().toISOString().replaceAll(/[:.]/gu, "-"));
			this.options.onNotice(`profile: deleted ${name} - backed up to ${backup}`, "info");
			this.selected = undefined;
			this.showPicker();
		} catch (error: unknown) {
			this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
		}
	}

	private showPicker(): void {
		this.scene = "picker";
		this.list = this.makePicker();
	}

	private showEditor(): void {
		this.scene = "editor";
		this.list = this.makeEditor();
	}

	private async useProfile(name: string): Promise<void> {
		if (this.usePending) return;
		this.usePending = true;
		try {
			setActiveProfile(this.options.agentDir, name);
			await this.options.onUse(name);
			const effective = this.options.activeProfile();
			if (effective === name) {
				this.options.onNotice(`profile: ${name}`, "info");
			} else {
				this.options.onNotice(
					`profile: ${name} saved; effective profile remains ${effective} due to project profile pin`,
					"warning",
				);
			}
		} catch (error: unknown) {
			this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
		} finally {
			this.usePending = false;
		}
	}
}

function profileDescription(body: Readonly<Record<string, unknown>> | undefined): string {
	if (body === undefined) return "unreadable";
	const model = body["model"];
	return typeof model === "string" && model !== "" ? model : "profile settings";
}

function nextProfileName(base: string, names: readonly string[]): string {
	for (let index = 2; index < 10_000; index += 1) {
		const candidate = `${base}-${index}`;
		if (!names.includes(candidate) && isProfileName(candidate)) return candidate;
	}
	throw new Error(`could not find an available duplicate name for ${base}`);
}
