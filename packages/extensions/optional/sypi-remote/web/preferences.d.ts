export interface Preferences {
  readonly density: string;
  readonly textSize: string;
  readonly codeFontSize: string;
  readonly colorScheme: string;
  readonly reducedMotion: string;
  readonly messageWrapping: string;
  readonly diffMode: string;
  readonly diffWhitespace: string;
  readonly notifications: string;
  readonly tts: string;
}

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getPreferences(storage?: PreferenceStorage): Preferences;
export function applyPreferences(
  values: unknown,
  options?: {
    readonly root?: {
      readonly dataset: Record<string, string>;
      readonly style: { setProperty(key: string, value: string): void };
    };
    readonly matchMedia?: (query: string) => { readonly matches: boolean };
  },
): Preferences;
export function mountPreferences(options?: Record<string, unknown>): unknown;
