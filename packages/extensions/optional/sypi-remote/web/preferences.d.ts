export type PreferenceMode = "default" | "on" | "off";
export type NotificationPermission = "default" | "granted" | "denied" | "unavailable";
export type PreferenceSection = "display" | "notifications" | "read-aloud";

export interface Preferences {
  readonly density: string;
  readonly textSize: string;
  readonly codeFontSize: string;
  readonly colorScheme: string;
  readonly reducedMotion: string;
  readonly messageWrapping: string;
  readonly diffMode: string;
  readonly diffWhitespace: string;
  readonly notifications: PreferenceMode;
  readonly tts: PreferenceMode;
  readonly ttsVoice: string;
  readonly ttsRate: number;
}

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PreferenceRoot {
  readonly dataset: Record<string, string>;
  readonly style: { setProperty(key: string, value: string): void };
}

export interface PreferenceNotificationApi {
  readonly permission?: string;
  requestPermission(): Promise<string> | string;
}

export interface PreferenceSpeechVoice {
  readonly name?: string;
  readonly lang?: string;
  readonly voiceURI?: string;
}

export interface PreferenceSpeechApi {
  speak(utterance: unknown): void;
  cancel(): void;
  getVoices?(): readonly PreferenceSpeechVoice[];
  addEventListener?(name: string, listener: () => void): void;
  removeEventListener?(name: string, listener: () => void): void;
}

export interface PreferenceCapabilities {
  readonly notifications?: boolean;
  readonly tts?: boolean;
  readonly deviceTts?: boolean;
}

export interface PreferenceStatus {
  readonly message: string;
  readonly kind: "info" | "warning" | "error";
  readonly controller: PreferencesController;
}

export interface PreferencesOptions {
  readonly document?: {
    readonly createElement: (tag: string) => unknown;
    readonly body: { append(...children: unknown[]): void };
    readonly documentElement?: PreferenceRoot;
    readonly activeElement?: { focus(options?: { preventScroll?: boolean }): void };
    readonly defaultView?: { readonly CustomEvent?: unknown };
  };
  readonly eventTarget?: { dispatchEvent(event: unknown): boolean };
  readonly root?: PreferenceRoot;
  readonly storage?: PreferenceStorage;
  readonly matchMedia?: (query: string) => { readonly matches: boolean };
  readonly returnFocus?: { focus(options?: { preventScroll?: boolean }): void };
  readonly capabilities?: PreferenceCapabilities;
  readonly notification?: PreferenceNotificationApi;
  readonly speechSynthesis?: PreferenceSpeechApi;
  readonly speechSynthesisUtterance?: new (text: string) => {
    rate: number;
    voice?: PreferenceSpeechVoice;
  };
  readonly muted?: boolean;
  readonly privacyMode?: boolean;
  readonly isMuted?: () => boolean;
  readonly previewText?: string;
  readonly onStatus?: (status: PreferenceStatus) => void;
}

export interface PreferencesController {
  readonly element: Element;
  get(): Preferences;
  getCapabilities(): {
    readonly notifications: boolean;
    readonly tts: boolean;
    readonly permission: NotificationPermission;
  };
  getVoices(): readonly { readonly id: string; readonly name: string; readonly lang: string }[];
  getSection(): PreferenceSection;
  update(patch: unknown): Preferences;
  show(initialSection?: PreferenceSection): void;
  hide(): void;
  requestNotifications(): Promise<{ readonly ok: boolean; readonly reason?: string }>;
  previewSpeech(): { readonly ok: boolean; readonly reason?: string };
  stopSpeech(): { readonly ok: boolean; readonly reason?: string };
  refreshVoices(): readonly { readonly id: string; readonly name: string; readonly lang: string }[];
  refreshNotificationPermission(): NotificationPermission;
  destroy(): void;
}

export function getPreferences(storage?: PreferenceStorage): Preferences;
export function applyPreferences(values: unknown, options?: PreferencesOptions): Preferences;
export function mountPreferences(options?: PreferencesOptions): PreferencesController;
