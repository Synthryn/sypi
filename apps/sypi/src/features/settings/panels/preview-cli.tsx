import type { PreviewKit } from "./preview-kit.tsx";
import { ZEN_KIT } from "./preview-zen.tsx";

/**
 * The Minimal (plain scrolling CLI) preview pieces. This is the one seam where the CLI
 * composer, status line and tool lines plug in; until they are wired here it borrows Zen's one-row pieces.
 */
export const MINIMAL_KIT: PreviewKit = ZEN_KIT;
