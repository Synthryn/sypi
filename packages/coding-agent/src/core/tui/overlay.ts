import type {
	Component,
	KeybindingsManager,
	OverlayHandle,
	OverlayOptions,
	TUI,
} from "@synthryn/sypi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";

export type OverlayComponent = Component & { dispose?(): void };

export type OverlayFactory<T> = (
	tui: TUI,
	theme: Theme,
	keybindings: KeybindingsManager,
	done: (value: T) => void,
) => OverlayComponent | Promise<OverlayComponent>;

export interface OverlayHostOptions {
	overlayOptions?: OverlayOptions | (() => OverlayOptions);
	onHandle?: (handle: OverlayHandle) => void;
}

export interface OverlayHost {
	custom<T>(factory: OverlayFactory<T>, options?: OverlayHostOptions & { overlay?: boolean }): Promise<T>;
}

export interface OverlayController<T> {
	readonly result: Promise<T>;
	cancel(): void;
}

/** Mount a focused overlay with a host-independent cancellation path. */
export function mountOverlay<T>(
	host: OverlayHost,
	factory: OverlayFactory<T>,
	options: OverlayHostOptions & { cancelValue: () => T },
): OverlayController<T> {
	let finish: ((value: T) => void) | undefined;
	let handle: OverlayHandle | undefined;
	let cancelRequested = false;
	let closed = false;
	const result = host
		.custom<T>(
			(tui, theme, keybindings, done) => {
				finish = done;
				if (cancelRequested) done(options.cancelValue());
				return factory(tui, theme, keybindings, done);
			},
			{
				overlay: true,
				...(options.overlayOptions === undefined ? {} : { overlayOptions: options.overlayOptions }),
				onHandle: (next) => {
					handle = next;
					options.onHandle?.(next);
					if (cancelRequested) next.hide();
				},
			},
		)
		.then((value) => {
			closed = true;
			return value;
		});
	return {
		result,
		cancel: (): void => {
			if (closed || cancelRequested) return;
			cancelRequested = true;
			handle?.hide();
			finish?.(options.cancelValue());
		},
	};
}
