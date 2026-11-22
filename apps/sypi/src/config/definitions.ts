import { gemEnabled, gemGlyph, gemRows, gemSeam } from "./domains/gem.ts";
import { keyQuit, keyThemeNext } from "./domains/keys.ts";
import {
  labelComposerPlaceholder,
  labelEmptyTranscript,
  labelStatusPlaceholder,
  labelTitle,
} from "./domains/labels.ts";
import { INTENT_SETTINGS } from "./domains/intent.ts";
import { STATUSLINE_SETTINGS } from "./domains/statusline.ts";
import { TODOS_SETTINGS } from "./domains/todos.ts";
import { density } from "./domains/layout.ts";
import { themeDirectory, themeId, themeOverrides } from "./domains/theme.ts";
import { createRegistry } from "./registry.ts";

export {
  density,
  gemEnabled,
  gemGlyph,
  gemRows,
  gemSeam,
  keyQuit,
  keyThemeNext,
  labelComposerPlaceholder,
  labelEmptyTranscript,
  labelStatusPlaceholder,
  labelTitle,
  themeDirectory,
  themeId,
  themeOverrides,
};

/** Every setting the client knows. A domain adds its definitions here. */
export const SETTINGS = createRegistry([
  themeId,
  themeDirectory,
  themeOverrides,
  density,
  gemEnabled,
  gemRows,
  gemGlyph,
  gemSeam,
  labelTitle,
  labelEmptyTranscript,
  labelComposerPlaceholder,
  labelStatusPlaceholder,
  keyThemeNext,
  keyQuit,
  ...STATUSLINE_SETTINGS,
  ...INTENT_SETTINGS,
  ...TODOS_SETTINGS,
]);
