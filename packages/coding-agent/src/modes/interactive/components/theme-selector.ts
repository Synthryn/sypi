import { ThemeGalleryComponent } from "./theme-gallery.ts";

/** Backward-compatible entry point for extension theme selection. */
export class ThemeSelectorComponent extends ThemeGalleryComponent {
  constructor(
    currentTheme: string,
    onSelect: (themeName: string) => void,
    onCancel: () => void,
    onPreview: (themeName: string) => void,
  ) {
    super({ currentTheme, onSelect, onCancel, onPreview });
  }
}
