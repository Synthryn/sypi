import { type Component, getKeybindings, truncateToWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";
import { APP_NAME } from "../../../config.ts";
import { Intro, type MotionLevel } from "../../../core/tui/index.ts";
import { type TerminalTheme, theme } from "../theme/theme.ts";

export type FirstTimeSetupResult =
	| {
			readonly kind: "completed";
			readonly theme: TerminalTheme;
			readonly shareAnalytics: boolean;
	  }
	| { readonly kind: "skipped" };

export type MotionSchedule = (periodMs: number, callback: () => void) => () => void;

export interface FirstTimeSetupOptions {
	readonly detectedTheme: TerminalTheme;
	readonly motionLevel?: MotionLevel;
	readonly now?: () => number;
	readonly schedule?: MotionSchedule;
	readonly onThemePreview: (themeName: TerminalTheme) => void;
	readonly onRequestRender?: () => void;
	readonly onSubmit: (result: FirstTimeSetupResult) => void;
	readonly onCancel: () => void;
}

const THEME_OPTIONS: ReadonlyArray<{ value: TerminalTheme; label: string }> = [
	{ value: "dark", label: "dark interface" },
	{ value: "light", label: "light interface" },
];

const ANALYTICS_OPTIONS: ReadonlyArray<{ value: boolean; label: string }> = [
	{ value: false, label: "keep diagnostics local" },
	{ value: true, label: "share anonymous diagnostics" },
];

const EXIT_OPTIONS = ["resume setup", "skip future setup", "leave setup pending"] as const;

type SetupScene = "intro" | "theme" | "analytics" | "exit";

function scheduleInterval(periodMs: number, callback: () => void): () => void {
	const interval = setInterval(callback, periodMs);
	interval.unref();
	return () => clearInterval(interval);
}

/** Package-owned first-run flow with one skippable signature reveal. */
export class FirstTimeSetupComponent implements Component {
	private readonly options: FirstTimeSetupOptions;
	private scene: SetupScene = "intro";
	private sceneBeforeExit: Exclude<SetupScene, "exit"> = "intro";
	private themeIndex: number;
	private analyticsIndex = 0;
	private exitIndex = 0;
	private readonly intro: Intro;
	private stopMotion: (() => void) | undefined;
	private disposed = false;

	constructor(options: FirstTimeSetupOptions) {
		this.options = options;
		this.themeIndex = Math.max(
			0,
			THEME_OPTIONS.findIndex((option) => option.value === options.detectedTheme),
		);
		this.intro = new Intro({
			level: options.motionLevel ?? "full",
			foreground: (color, text) => theme.fg(color, text),
			...(options.now === undefined ? {} : { now: options.now }),
		});
		this.intro.start();
		const periodMs = this.intro.periodMs;
		if (periodMs > 0) {
			this.stopMotion = (options.schedule ?? scheduleInterval)(periodMs, () => {
				if (this.disposed) return;
				if (this.intro.done) {
					this.stopIntroMotion();
				}
				this.options.onRequestRender?.();
			});
		}
	}

	invalidate(): void {}

	render(width: number): string[] {
		const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
		const innerWidth = Math.max(1, columns - 2);
		const border = theme.fg("border", "-".repeat(columns));
		const body = this.renderBody(innerWidth).flatMap((line) =>
			line === "" ? [""] : wrapTextWithAnsi(line, innerWidth),
		);
		const framed = body.map((line) => truncateToWidth(` ${line}`, columns, ""));
		return [border, ...framed, border];
	}

	handleInput(keyData: string): void {
		if (this.disposed) return;
		const keybindings = getKeybindings();
		const cancel = keybindings.matches(keyData, "tui.select.cancel");
		if (this.scene === "exit") {
			this.handleExitInput(keyData, cancel);
			return;
		}

		if (cancel) {
			this.sceneBeforeExit = this.scene;
			this.scene = "exit";
			this.exitIndex = 0;
			this.options.onRequestRender?.();
			return;
		}

		if (this.scene === "intro") {
			if (!this.intro.done) {
				this.intro.settle();
				this.stopIntroMotion();
				this.options.onRequestRender?.();
				return;
			}
			if (keybindings.matches(keyData, "tui.select.confirm") || keyData === "\n") {
				this.scene = "theme";
				this.options.onRequestRender?.();
			}
			return;
		}

		const delta = this.selectionDelta(keyData);
		if (delta !== 0) {
			this.moveSelection(delta);
			return;
		}
		if (!keybindings.matches(keyData, "tui.select.confirm") && keyData !== "\n") return;
		if (this.scene === "theme") {
			this.scene = "analytics";
			this.options.onRequestRender?.();
			return;
		}
		this.options.onSubmit({
			kind: "completed",
			theme: THEME_OPTIONS[this.themeIndex].value,
			shareAnalytics: ANALYTICS_OPTIONS[this.analyticsIndex].value,
		});
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stopIntroMotion();
	}

	private renderBody(width: number): string[] {
		if (this.scene === "intro") {
			const intro = this.intro.render(width);
			return [
				...intro,
				width >= 28 ? theme.fg("muted", "quiet defaults, explicit choices") : "",
				"",
				theme.fg("text", `welcome to ${APP_NAME}`),
				theme.fg("muted", "enter continue  esc setup options"),
			];
		}
		if (this.scene === "theme") {
			return [
				theme.fg("accent", "interface"),
				theme.fg("muted", `terminal appears ${this.options.detectedTheme}`),
				"",
				...this.optionLines(
					THEME_OPTIONS.map((option) => option.label),
					this.themeIndex,
				),
				"",
				theme.fg("muted", "up/down move  enter continue  esc setup options"),
			];
		}
		if (this.scene === "analytics") {
			return [
				theme.fg("accent", "diagnostics"),
				theme.fg("muted", "sharing is optional and off by default"),
				"",
				...this.optionLines(
					ANALYTICS_OPTIONS.map((option) => option.label),
					this.analyticsIndex,
				),
				"",
				theme.fg("muted", "up/down move  enter finish  esc setup options"),
			];
		}
		return [
			theme.fg("warning", "setup options"),
			theme.fg("muted", "skipping writes one receipt; leaving keeps setup pending"),
			"",
			...this.optionLines(EXIT_OPTIONS, this.exitIndex),
			"",
			theme.fg("muted", "up/down move  enter choose  esc back"),
		];
	}

	private optionLines(labels: readonly string[], selected: number): string[] {
		return labels.map((label, index) => {
			const marker = index === selected ? "> " : "  ";
			return index === selected ? theme.fg("accent", `${marker}${label}`) : theme.fg("text", `${marker}${label}`);
		});
	}

	private selectionDelta(keyData: string): -1 | 0 | 1 {
		const keybindings = getKeybindings();
		if (keybindings.matches(keyData, "tui.select.up") || keyData === "k") return -1;
		if (keybindings.matches(keyData, "tui.select.down") || keyData === "j") return 1;
		return 0;
	}

	private moveSelection(delta: -1 | 1): void {
		if (this.scene === "theme") {
			const next = Math.max(0, Math.min(THEME_OPTIONS.length - 1, this.themeIndex + delta));
			if (next !== this.themeIndex) {
				this.themeIndex = next;
				this.options.onThemePreview(THEME_OPTIONS[next].value);
			}
		} else if (this.scene === "analytics") {
			this.analyticsIndex = Math.max(0, Math.min(ANALYTICS_OPTIONS.length - 1, this.analyticsIndex + delta));
		}
		this.options.onRequestRender?.();
	}

	private handleExitInput(keyData: string, cancel: boolean): void {
		if (cancel) {
			this.scene = this.sceneBeforeExit;
			this.options.onRequestRender?.();
			return;
		}
		const delta = this.selectionDelta(keyData);
		if (delta !== 0) {
			this.exitIndex = Math.max(0, Math.min(EXIT_OPTIONS.length - 1, this.exitIndex + delta));
			this.options.onRequestRender?.();
			return;
		}
		const keybindings = getKeybindings();
		if (!keybindings.matches(keyData, "tui.select.confirm") && keyData !== "\n") return;
		if (this.exitIndex === 0) {
			this.scene = this.sceneBeforeExit;
			this.options.onRequestRender?.();
		} else if (this.exitIndex === 1) {
			this.options.onSubmit({ kind: "skipped" });
		} else {
			this.options.onCancel();
		}
	}

	private stopIntroMotion(): void {
		const stop = this.stopMotion;
		this.stopMotion = undefined;
		stop?.();
	}
}
