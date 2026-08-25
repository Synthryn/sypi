export interface DiffLine {
  readonly kind: string;
  readonly text: string;
  readonly oldLine?: number;
  readonly newLine?: number;
}

export interface DiffHunk {
  readonly section?: string;
  readonly lines: readonly DiffLine[];
}

export interface DiffFile {
  readonly path: string;
  readonly status?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly binary?: boolean;
  readonly hunks: readonly DiffHunk[];
}

export interface DiffRow {
  readonly kind: string;
  readonly count?: number;
  readonly expandable?: boolean;
  readonly lines?: readonly DiffLine[];
}

export function boundedDiffText(value: unknown, maxBytes?: number): string;
export function parseDiff(input: string): {
  readonly files: readonly DiffFile[];
  readonly stats: {
    readonly files: number;
    readonly additions: number;
    readonly deletions: number;
    readonly binary: number;
  };
};
export const parseUnifiedDiff: typeof parseDiff;
export function buildDiffRows(
  file: DiffFile,
  options?: { readonly contextLines?: number; readonly collapseUnchanged?: boolean },
): readonly DiffRow[];
export function getRenderWindow(
  total: number,
  scrollTop: number,
  height: number,
  lineHeight: number,
): { readonly start: number; readonly end: number };
export function resolveDiffMode(preference?: string, width?: number): string;
export function createDiffViewer(options?: Record<string, unknown>): {
  getDocument(): ReturnType<typeof parseDiff>;
  getState(): {
    readonly mode: string;
    readonly modePreference: string;
    readonly lineNumbers: boolean;
    readonly showWhitespace: boolean;
    readonly files: number;
    readonly selectedFile: number;
    readonly currentHunkIndex: number;
    readonly fileQuery: string;
    readonly renderCount: number;
    readonly renderedRows: number;
  };
  mount(target: unknown): void;
  setDiff(input: unknown): unknown;
  setOptions(options: Record<string, unknown>): unknown;
  nextFile(): boolean;
  previousFile(): boolean;
  nextHunk(): boolean;
  previousHunk(): boolean;
  focusFile(path: string): boolean;
  copyPath(path: string): Promise<boolean>;
  copyHunk(path: string, hunkIndex?: number): Promise<boolean>;
  setScope(scope: unknown): boolean;
  destroy(): void;
};
