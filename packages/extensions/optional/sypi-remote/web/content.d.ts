export function safeUrl(value: unknown, image?: boolean): string | undefined;
export function boundedText(value: unknown): string;
export function viewerKeyAction(
  key: string,
  modifiers: boolean,
  findFocused: boolean,
): "find" | "clear-find" | undefined;
export function renderMarkdown(value: unknown): {
  readonly html: string;
  readonly outline: readonly {
    readonly id: string;
    readonly level: number;
    readonly title: string;
  }[];
};
export function mountContentViewer(target: unknown, options?: Record<string, unknown>): unknown;
