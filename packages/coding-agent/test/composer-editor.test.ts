import { TUI, type Component, type EditorComponent, visibleWidth } from "@synthryn/sypi-tui";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { ComposerEditor } from "../src/modes/interactive/components/composer-editor.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { getEditorTheme, initTheme } from "../src/modes/interactive/theme/theme.ts";

class TestEditor implements EditorComponent {
	text = "draft";
	disposed = false;
	onSubmit?: (text: string) => void;
	onChange?: (text: string) => void;

	getText(): string {
		return this.text;
	}

	setText(text: string): void {
		this.text = text;
		this.onChange?.(text);
	}

	handleInput(_data: string): void {}

	render(_width: number): string[] {
		return [];
	}

	invalidate(): void {}

	dispose(): void {
		this.disposed = true;
	}
}

type ReplacementContext = {
	editor: EditorComponent;
	defaultEditor: TestEditor & {
		borderColor: (text: string) => string;
		getPaddingX: () => number;
		getAutocompleteMaxVisible: () => number;
		actionHandlers: Map<string, () => void>;
	};
	editorComponentFactory: unknown;
	autocompleteProvider: undefined;
	keybindings: KeybindingsManager;
	ui: { setFocus: (component: Component) => void; requestRender: () => void };
	editorContainer: { clear: () => void; addChild: (component: Component) => void };
	showWarning: (message: string) => void;
	captureEditorDraft: unknown;
	restoreEditorDraft: unknown;
	configureReplacementEditor: unknown;
};

type InteractiveModePrivate = {
	setCustomEditorComponent(this: ReplacementContext, factory: unknown): void;
	captureEditorDraft(this: ReplacementContext, editor: EditorComponent): unknown;
	restoreEditorDraft(this: ReplacementContext, editor: EditorComponent, snapshot: unknown): void;
	configureReplacementEditor(this: ReplacementContext, editor: EditorComponent, snapshot: unknown): void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrivate;

describe("package composer", () => {
	it("renders a semantic, width-safe composer at 20 columns", () => {
		initTheme("dark");
		const composer = new ComposerEditor(
			new TUI(new VirtualTerminal(20, 8)),
			getEditorTheme(),
			KeybindingsManager.create(),
		);
		composer.focused = true;
		const lines = composer.render(20);

		expect(lines.some((line) => line.includes("sypi"))).toBe(true);
		expect(lines.some((line) => line.includes("enter send"))).toBe(true);
		expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
	});

	it("keeps editor, draft, focus, and provider transaction intact when replacement fails", () => {
		const previous = new TestEditor();
		const defaultEditor = Object.assign(new TestEditor(), {
			borderColor: (text: string) => text,
			getPaddingX: () => 0,
			getAutocompleteMaxVisible: () => 5,
			actionHandlers: new Map<string, () => void>(),
		});
		const warnings: string[] = [];
		const focus: Component[] = [];
		const children: Component[] = [];
		const context: ReplacementContext = {
			editor: previous,
			defaultEditor,
			editorComponentFactory: undefined,
			autocompleteProvider: undefined,
			keybindings: KeybindingsManager.create(),
			ui: { setFocus: (component) => focus.push(component), requestRender: () => {} },
			editorContainer: { clear: () => children.splice(0), addChild: (component) => children.push(component) },
			showWarning: (message) => warnings.push(message),
			captureEditorDraft: interactiveModePrototype.captureEditorDraft,
			restoreEditorDraft: interactiveModePrototype.restoreEditorDraft,
			configureReplacementEditor: interactiveModePrototype.configureReplacementEditor,
		};

		interactiveModePrototype.setCustomEditorComponent.call(context, () => {
			throw new Error("factory rejected");
		});

		expect(context.editor).toBe(previous);
		expect(previous.getText()).toBe("draft");
		expect(previous.disposed).toBe(false);
		expect(children).toEqual([]);
		expect(focus).toEqual([]);
		expect(warnings).toEqual(["factory rejected"]);
	});
});
