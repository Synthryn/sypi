import type { KeybindingsManager, OverlayHandle, TUI } from "@synthryn/sypi-tui";
import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
	activityMessage,
	ActivityService,
	activitySubject,
	backgroundSpan,
	card,
	formatDuration,
	mountOverlay,
	renderStyledText,
	span,
	styledWidth,
	tuiComponent,
} from "../src/core/tui/index.ts";
import type { OverlayFactory, OverlayHostOptions } from "../src/core/tui/overlay.ts";
import type { BoundTheme } from "../src/core/tui/span.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const theme: BoundTheme = {
	fg: (color, text) => `<${color}>${text}</${color}>`,
	bg: (color, text) => `[${color}]${text}[/${color}]`,
	bold: (text) => `*${text}*`,
};

const identityTheme: BoundTheme = {
	fg: (_color, text) => text,
	bg: (_color, text) => text,
	bold: (text) => text,
};

describe("styled text", () => {
	it("renders nested foreground and background roles without changing visible width", () => {
		const text = backgroundSpan("selectedBg", "a", span("accent", "界"), "b");
		expect(renderStyledText(text, theme)).toBe(
			"[selectedBg]a[/selectedBg][selectedBg]<accent>界</accent>[/selectedBg][selectedBg]b[/selectedBg]",
		);
		expect(styledWidth(text)).toBe(4);
	});
});

describe("card", () => {
	it("keeps every rendered line inside the requested width", () => {
		const render = card({
			title: span("accent", "long title"),
			status: span("success", "ready"),
			body: ["a body line that cannot fit", "界界界"],
			hint: "enter select",
			theme: identityTheme,
		});
		for (const width of [1, 2, 8, 20, 40]) {
			for (const line of render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
	});

	it("applies an optional panel background to every complete line", () => {
		const lines = card({
			title: "title",
			body: ["body"],
			theme: identityTheme,
			panelBackground: (line) => `\x1b[40m${line}\x1b[49m`,
		})(30);
		expect(lines).toHaveLength(3);
		expect(lines.every((line) => line.startsWith("\x1b[40m") && line.endsWith("\x1b[49m"))).toBe(
			true,
		);
	});
});

describe("tuiComponent", () => {
	it("caches by width and state key, clamps output, and forwards lifecycle methods", () => {
		let state = "one";
		const render = vi.fn<() => string[]>(() => ["far too long"]);
		const input = vi.fn<(data: string) => void>();
		const dispose = vi.fn<() => void>();
		const component = tuiComponent({
			render,
			stateKey: () => state,
			handleInput: input,
			dispose,
		});

		expect(component.render(4).map(stripAnsi)).toEqual(["far…"]);
		expect(component.render(4).map(stripAnsi)).toEqual(["far…"]);
		expect(render).toHaveBeenCalledTimes(1);
		state = "two";
		component.render(4);
		expect(render).toHaveBeenCalledTimes(2);
		component.invalidate();
		component.render(4);
		expect(render).toHaveBeenCalledTimes(3);
		component.handleInput?.("x");
		component.dispose?.();
		expect(input).toHaveBeenCalledWith("x");
		expect(dispose).toHaveBeenCalledOnce();
	});
});

describe("mountOverlay", () => {
	it("forces overlay mode and resolves through the component callback", async () => {
		let submit: (() => void) | undefined;
		let overlay = false;
		const controller = mountOverlay(
			{
				custom: async <T>(
					factory: OverlayFactory<T>,
					options?: OverlayHostOptions & { overlay?: boolean },
				): Promise<T> => {
					overlay = options?.overlay === true;
					let resolveResult: ((value: T) => void) | undefined;
					const result = new Promise<T>((resolve) => {
						resolveResult = resolve;
					});
					await factory(
						{} as TUI,
						{} as Theme,
						{} as KeybindingsManager,
						(value) => resolveResult?.(value),
					);
					return result;
				},
			},
			(_tui, _theme, _keybindings, done) => {
				submit = () => done("submitted");
				return { render: () => [], invalidate: () => {} };
			},
			{ cancelValue: () => "cancelled" },
		);
		expect(overlay).toBe(true);
		submit?.();
		expect(await controller.result).toBe("submitted");
	});

	it("cancels before host mount and hides a handle created afterward", async () => {
		let invokeFactory: (() => void) | undefined;
		let hidden = false;
		const controller = mountOverlay(
			{
				custom: <T>(
					factory: OverlayFactory<T>,
					options?: OverlayHostOptions & { overlay?: boolean },
				): Promise<T> => {
					let resolveResult: ((value: T) => void) | undefined;
					const result = new Promise<T>((resolve) => {
						resolveResult = resolve;
					});
					invokeFactory = () => {
						void factory(
							{} as TUI,
							{} as Theme,
							{} as KeybindingsManager,
							(value) => resolveResult?.(value),
						);
						const handle: OverlayHandle = {
							hide: () => (hidden = true),
							setHidden: () => {},
							isHidden: () => false,
							focus: () => {},
							unfocus: () => {},
							isFocused: () => false,
						};
						options?.onHandle?.(handle);
					};
					return result;
				},
			},
			() => ({ render: () => [], invalidate: () => {} }),
			{ cancelValue: () => "cancelled" },
		);
		controller.cancel();
		invokeFactory?.();
		expect(await controller.result).toBe("cancelled");
		expect(hidden).toBe(true);
	});
});

describe("ActivityService", () => {
	it("bridges declaration and live-call lifecycle to subscribers", () => {
		const service = new ActivityService(() => 123);
		const seen: Array<string | undefined> = [];
		const unsubscribe = service.subscribe((current) => seen.push(current?.subject));
		service.declare("read", { verb: "reading", subject: (args) => String(args) });

		expect(service.begin("call-1", "read", "/repo/one.ts")).toBe(true);
		service.update("call-1", "/repo/two.ts");
		expect(service.current()).toEqual({
			id: "call-1",
			tool: "read",
			verb: "reading",
			subject: "two.ts",
			startedAt: 123,
		});
		service.end("call-1");
		unsubscribe();
		expect(seen).toEqual([undefined, "one.ts", "two.ts", undefined]);
	});

	it("keeps newest live call current and restores previous work when it ends", () => {
		const service = new ActivityService(() => 1);
		service.declare("read", { verb: "reading" });
		service.begin("first", "read");
		service.begin("second", "read");
		expect(service.current()?.id).toBe("second");
		service.end("second");
		expect(service.current()?.id).toBe("first");
	});

	it("does not leak leading environment values", () => {
		expect(activitySubject("TOKEN=hunter2 /usr/bin/npm run check")).toBe("npm");
		expect(activitySubject("TOKEN='hunter two' /usr/bin/npm run check")).toBe("npm");
		expect(activitySubject("TOKEN='incomplete secret")).toBe("");
	});

	it("returns an unregister function that cannot remove a newer declaration", () => {
		const service = new ActivityService();
		const unregisterOld = service.declare("read", { verb: "old" });
		service.declare("read", { verb: "new" });
		unregisterOld();
		expect(service.phrase("read", {})).toEqual({ verb: "new", subject: "" });
	});
});

describe("activityMessage", () => {
	it("drops elapsed and subject before truncating the verb", () => {
		const phrase = { verb: "reading", subject: "manager.ts" };
		expect(activityMessage(phrase, 40, 12_000)).toBe("reading manager.ts · 12s");
		expect(activityMessage(phrase, 18, 12_000)).toBe("reading manager.ts");
		expect(activityMessage(phrase, 8, 12_000)).toBe("reading");
		expect(stripAnsi(activityMessage(phrase, 4, 12_000))).toBe("rea…");
	});
});

describe("formatDuration", () => {
	it("formats compact tool-card elapsed time", () => {
		expect(formatDuration(300)).toBe("0.3s");
		expect(formatDuration(64_000)).toBe("1m04s");
		expect(formatDuration(-1)).toBe("0.0s");
	});
});
