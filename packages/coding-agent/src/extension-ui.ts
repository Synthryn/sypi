/** Safe terminal UI primitives for optional extensions. */
export {
	span,
	type Foreground as Fg,
	type StyledText,
} from "./core/tui/span.ts";
export {
	ListSurface,
	type ListSurfaceOptions,
	type SurfaceItem,
} from "./core/tui/list-surface.ts";
export {
	surfaceComponent,
	type ListSurfaceComponent,
} from "./core/tui/list-surface-mount.ts";
