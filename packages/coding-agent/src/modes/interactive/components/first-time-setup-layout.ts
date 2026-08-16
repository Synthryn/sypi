export const SETUP_TOP_PADDING = 2;
export const RULE_MAX_COLUMNS = 24;

export interface RenderEntry {
  readonly text: string;
  readonly option?: number;
  /** Key legend row rendered after the scene content. */
  readonly footer?: boolean;
  /** Detail paragraph; collapsed to one truncated line when the scene overflows. */
  readonly detail?: boolean;
  /** Centered horizontally when it fits on one line. */
  readonly center?: boolean;
  /** One unbroken line, truncated to the surface width. */
  readonly fit?: boolean;
}
