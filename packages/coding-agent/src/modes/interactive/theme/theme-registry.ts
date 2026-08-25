import * as fs from "node:fs";
import { getCustomThemesDir } from "../../../config.ts";
import { closeWatcher, watchWithErrorHandler } from "../../../utils/fs-watch.ts";
import {
  DEFAULT_THEME,
  assertThemeNameIsValid,
  isBuiltinTheme,
  loadTheme,
  loadThemeFromPath,
  resolveCustomThemePath,
} from "./theme-loading.ts";
import type { Theme } from "./theme-model.ts";

const THEME_KEY = Symbol.for("@synthryn/sypi-coding-agent:theme");

// Export theme as a getter that reads from globalThis
// This ensures all module instances (tsx, jiti) see the same theme
export const theme: Theme = new Proxy({} as Theme, {
  get(_target, prop) {
    const t = (globalThis as Record<symbol, Theme>)[THEME_KEY];
    if (!t) throw new Error("Theme not initialized. Call initTheme() first.");
    return (t as unknown as Record<string | symbol, unknown>)[prop];
  },
});

function setGlobalTheme(t: Theme): void {
  (globalThis as Record<symbol, Theme>)[THEME_KEY] = t;
}

let currentThemeName: string | undefined;
let themeWatcher: fs.FSWatcher | undefined;
let themeReloadTimer: NodeJS.Timeout | undefined;
let onThemeChangeCallback: (() => void) | undefined;
const registeredThemes = new Map<string, Theme>();

export function getRegisteredThemes(): ReadonlyMap<string, Theme> {
  return registeredThemes;
}

export function getCurrentThemeName(): string | undefined {
  return currentThemeName;
}

export function setRegisteredThemes(themes: Theme[]): void {
  registeredThemes.clear();
  for (const registeredTheme of themes) {
    if (registeredTheme.name) {
      assertThemeNameIsValid(registeredTheme.name);
      registeredThemes.set(registeredTheme.name, registeredTheme);
    }
  }
}

export function initTheme(name: string, enableWatcher: boolean = false): void {
  const resolvedName = name === "dark" ? DEFAULT_THEME : name;
  currentThemeName = resolvedName;
  try {
    setGlobalTheme(loadTheme(resolvedName, undefined, registeredThemes));
    if (enableWatcher) {
      startThemeWatcher();
    }
  } catch {
    // Theme is invalid - fall back to the shipped default silently
    currentThemeName = DEFAULT_THEME;
    setGlobalTheme(loadTheme(DEFAULT_THEME, undefined, registeredThemes));
    // Don't start watcher for fallback theme
  }
}

export function setTheme(
  name: string,
  enableWatcher: boolean = false,
): { success: boolean; error?: string } {
  const resolvedName = name === "dark" ? DEFAULT_THEME : name;
  currentThemeName = resolvedName;
  try {
    setGlobalTheme(loadTheme(resolvedName, undefined, registeredThemes));
    if (enableWatcher) {
      startThemeWatcher();
    }
    if (onThemeChangeCallback) {
      onThemeChangeCallback();
    }
    return { success: true };
  } catch (error) {
    // Theme is invalid - fall back to the shipped default
    currentThemeName = DEFAULT_THEME;
    setGlobalTheme(loadTheme(DEFAULT_THEME, undefined, registeredThemes));
    // Don't start watcher for fallback theme
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function setThemeInstance(themeInstance: Theme): void {
  setGlobalTheme(themeInstance);
  currentThemeName = "<in-memory>";
  stopThemeWatcher(); // Can't watch a direct instance
  if (onThemeChangeCallback) {
    onThemeChangeCallback();
  }
}

export function onThemeChange(callback: () => void): void {
  onThemeChangeCallback = callback;
}

function startThemeWatcher(): void {
  stopThemeWatcher();

  // Only watch custom themes.
  if (!currentThemeName || isBuiltinTheme(currentThemeName)) {
    return;
  }

  const customThemesDir = getCustomThemesDir();
  const watchedThemeName = currentThemeName;
  const watchedFileName = `${watchedThemeName}.json`;
  // A registered theme reaches here without passing through loadThemeJson, so
  // the name is contained here too; an uncontainable one is simply not watched.
  let themeFile: string;
  try {
    themeFile = resolveCustomThemePath(watchedThemeName);
  } catch {
    return;
  }

  // Only watch if the file exists
  if (!fs.existsSync(themeFile)) {
    return;
  }

  const scheduleReload = () => {
    if (themeReloadTimer) {
      clearTimeout(themeReloadTimer);
    }
    themeReloadTimer = setTimeout(() => {
      themeReloadTimer = undefined;

      // Ignore stale timers after switching themes or stopping the watcher
      if (currentThemeName !== watchedThemeName) {
        return;
      }

      // Keep the last successfully loaded theme active if the file is temporarily missing
      if (!fs.existsSync(themeFile)) {
        return;
      }

      try {
        // Reload the theme from disk and refresh the registry cache
        const reloadedTheme = loadThemeFromPath(themeFile);
        registeredThemes.set(watchedThemeName, reloadedTheme);
        setGlobalTheme(reloadedTheme);
        // Notify callback (to invalidate UI)
        if (onThemeChangeCallback) {
          onThemeChangeCallback();
        }
      } catch {
        // Ignore errors (file might be in invalid state while being edited)
      }
    }, 100);
  };

  themeWatcher =
    watchWithErrorHandler(
      customThemesDir,
      (_eventType, filename) => {
        if (currentThemeName !== watchedThemeName) {
          return;
        }
        if (!filename) {
          scheduleReload();
          return;
        }
        if (filename !== watchedFileName) {
          return;
        }
        scheduleReload();
      },
      () => {
        closeWatcher(themeWatcher);
        themeWatcher = undefined;
      },
    ) ?? undefined;
}

export function stopThemeWatcher(): void {
  if (themeReloadTimer) {
    clearTimeout(themeReloadTimer);
    themeReloadTimer = undefined;
  }
  closeWatcher(themeWatcher);
  themeWatcher = undefined;
}
