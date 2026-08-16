export interface ScratchContext {
  readonly sessionManager: {
    getSessionId?: () => string;
    getSessionFile: () => string | undefined;
  };
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
}

export interface ScratchSweepOptions {
  readonly exclude?: string;
  readonly now?: number;
}

export function scratchDir(session: string): string;
export function sweepScratch(maxAgeDays: number, options?: ScratchSweepOptions): string[];
export function ttlDays(ctx: ScratchContext): number;
export function keepOnExit(ctx?: ScratchContext): boolean;
export function sessionKey(ctx: ScratchContext): string;
export function resolveInDir(baseDir: string, name: string): string | undefined;
export function scratchContextMessage(directory: string): string;
export default function scratch(api: {
  registerTool(definition: unknown): void;
  on(event: string, handler: unknown): void;
}): void;
