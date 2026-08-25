export interface RemoteAction {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly run: (context: unknown) => unknown;
}

export interface ActionResult {
  readonly ok: boolean;
  readonly text?: string;
  readonly kind?: string;
  readonly reason?: string;
}

export interface ActionController {
  run(id: string): Promise<ActionResult>;
  copyLast(): Promise<ActionResult>;
  setOnline(online: boolean): boolean;
  startDictation(): Promise<ActionResult>;
  stopDictation(): ActionResult;
  speakLast(): Promise<ActionResult>;
  stopSpeaking(): ActionResult;
  registerAction(action: RemoteAction): boolean;
  state(): { readonly status?: { readonly message: string } };
}

export const DEFAULT_ACTIONS: readonly RemoteAction[];
export const DEFAULT_QUICK_ACTIONS: readonly string[];
export const TERMINAL_KEYS: Readonly<Record<string, string>>;
export function terminalTextForKey(key: string): string | undefined;
export function terminalTextForKeyboardEvent(event: {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly isComposing?: boolean;
}): string | undefined;
export function createActionController(options: Record<string, unknown>): ActionController;
export default createActionController;
