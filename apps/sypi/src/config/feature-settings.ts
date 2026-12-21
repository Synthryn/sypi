import type { SettingDefinition } from "./registry.ts";
import { APPEARANCE_SETTINGS } from "./domains/appearance.ts";
import { SCHEME_SETTINGS } from "./domains/scheme.ts";
import { GIT_SETTINGS } from "./domains/git.ts";
import { EDITORS_SETTINGS } from "./domains/editors.ts";
import { APPROVALS_SETTINGS } from "./domains/approvals.ts";
import { ASK_SETTINGS } from "./domains/ask.ts";
import { JOBS_SETTINGS } from "./domains/jobs.ts";
import { CORE_TOOL_SETTINGS } from "./domains/core-tools.ts";
import { CENTER_SETTINGS } from "./domains/center.ts";
import { SESSION_SETTINGS } from "./domains/session.ts";
import { SUBAGENTS_SETTINGS } from "./domains/subagents.ts";
import { LIBRARY_SETTINGS } from "./domains/library.ts";
import { HISTORY_SETTINGS } from "./domains/history.ts";
import { SWITCHING_SETTINGS } from "./domains/switching.ts";
import { PROMPTS_SETTINGS } from "./domains/prompts.ts";
import { USAGE_SETTINGS } from "./domains/usage.ts";
import { STATS_SETTINGS } from "./domains/stats.ts";
import { FAILURE_SETTINGS } from "./domains/failures.ts";
import { CHANGES_SETTINGS } from "./domains/changes.ts";
import { CHANGES_REVIEW_SETTINGS } from "./domains/changes-review.ts";
import { REPLAY_SETTINGS } from "./domains/replay.ts";
import { COPY_SETTINGS } from "./domains/copy.ts";
import { SLASH_COMMAND_SETTINGS } from "./domains/slash-commands.ts";
import { CONTEXT_VIEW_SETTINGS } from "./domains/context-view.ts";
import { FORK_SETTINGS } from "./domains/fork.ts";
import { MESSAGE_ACTIONS_SETTINGS } from "./domains/message-actions.ts";
import { PROMPT_HISTORY_SETTINGS } from "./domains/prompt-history.ts";
import { CONTEXT_MENU_SETTINGS } from "./domains/context-menu.ts";
import { RECEIPTS_SETTINGS } from "./domains/receipts.ts";
import { ORIGINALS_SETTINGS } from "./domains/originals.ts";
import { INSTRUCTIONS_SETTINGS } from "./domains/instructions.ts";
import { PROJECT_CONFIG_SETTINGS } from "./domains/project-config.ts";
import { MODEL_PRESET_SETTINGS } from "./domains/model-presets.ts";
import { QUEUE_SETTINGS } from "./domains/queue.ts";
import { QUIT_SETTINGS } from "./domains/quit.ts";
import { LEFTOVERS_SETTINGS } from "./domains/leftovers.ts";
import { SUBSCRIPTION_SETTINGS } from "./domains/subscription.ts";
import { ENVIRONMENT_SETTINGS } from "./domains/environment.ts";
import { NOTIFICATION_SETTINGS } from "./domains/notifications.ts";
import { MEMORY_SETTINGS } from "./domains/memory.ts";
import { EXTENSIONS_SETTINGS } from "./domains/extensions.ts";
import { MCP_SETTINGS } from "./domains/mcp.ts";
import { MCP_CONTEXT_SETTINGS } from "./domains/mcp-context.ts";
import { PLUGIN_VIEWS_SETTINGS } from "./domains/plugin-views.ts";
import { PLAN_MODE_SETTINGS } from "./domains/plan-mode.ts";
import { EXTENSION_OPS_SETTINGS } from "./domains/extension-ops.ts";
import { EXTENSION_SOURCES_SETTINGS } from "./domains/extension-sources.ts";
import { PLUGIN_BUNDLES_SETTINGS } from "./domains/plugin-bundles.ts";
import { SKILLS_SETTINGS } from "./domains/skills.ts";
import { RELOAD_SETTINGS } from "./domains/reload.ts";
import { COMPOSER_INPUT_SETTINGS } from "./domains/composer-input.ts";
import { MODELS_SETTINGS } from "./domains/models.ts";
import { MINIMAL_OVERLAY_SETTINGS } from "./domains/minimal-overlays.ts";
import { SEARCH_SETTINGS } from "./domains/search.ts";
import { SETTINGS_UI_SETTINGS } from "./domains/settings-ui.ts";
import { TOASTS_SETTINGS } from "./domains/toasts.ts";
import { UPDATE_SETTINGS } from "./domains/update.ts";
import { STUDIO_SETTINGS } from "./domains/studio.ts";
import { TOUR_SETTINGS } from "./domains/tour.ts";
import { FOCUS_SETTINGS } from "./domains/focus.ts";
import { PRIVACY_SETTINGS } from "./domains/privacy.ts";
import { STORAGE_SETTINGS } from "./domains/storage.ts";
import { SPLIT_SETTINGS } from "./domains/split.ts";
import { IMAGES_SETTINGS } from "./domains/images.ts";
import { AGENTS_SETTINGS } from "./domains/agents.ts";
import { RUNTIME_SETTINGS } from "./domains/runtime-settings.ts";
import { HAR_SETTINGS } from "./domains/har.ts";
import { ANNOTATE_SETTINGS } from "./domains/annotate.ts";
import { EMPTY_STATE_SETTINGS } from "./domains/empty-state.ts";
import { ONBOARDING_SETTINGS } from "./domains/onboarding.ts";
import { PROFILES_SETTINGS } from "./domains/profiles.ts";
import { IMPORT_SHEET_SETTINGS } from "./domains/import-sheet.ts";
import { PROFILE_EDITOR_SETTINGS } from "./domains/profile-editor.ts";
import { SHEETS_SETTINGS } from "./domains/sheets.ts";
import { GRANTS_SETTINGS } from "./domains/grants.ts";
import { DESTINATIONS_SETTINGS } from "./domains/destinations.ts";
import { FORGE_SETUP_SETTINGS } from "./domains/forge-setup.ts";
import { HTTP_SETUP_SETTINGS } from "./domains/http-setup.ts";
import { TRACKER_SETUP_SETTINGS } from "./domains/tracker-setup.ts";
import { PLUGIN_CREDENTIALS_SETTINGS } from "./domains/plugin-credentials.ts";
import { PLUGIN_EDITOR_SETTINGS } from "./domains/plugin-editor.ts";
import { PROMPT_KNOB_SETTINGS } from "./domains/prompt-knobs.ts";
import { BACKGROUND_MODEL_SETTINGS } from "./domains/background-model.ts";
import { PLUGIN_GHOST_SETTINGS } from "./domains/plugin-ghost.ts";
import { PLUGIN_SECRETS_SETTINGS } from "./domains/plugin-secrets.ts";

/** Settings of the feature domains, in settings-page order. A new feature domain adds its definitions here. */
export const FEATURE_SETTINGS: readonly SettingDefinition[] = [
  ...MEMORY_SETTINGS,
  ...EXTENSIONS_SETTINGS,
  ...MCP_SETTINGS,
  ...MCP_CONTEXT_SETTINGS,
  ...PLUGIN_VIEWS_SETTINGS,
  ...PLAN_MODE_SETTINGS,
  ...EXTENSION_OPS_SETTINGS,
  ...EXTENSION_SOURCES_SETTINGS,
  ...PLUGIN_BUNDLES_SETTINGS,
  ...SKILLS_SETTINGS,
  ...RELOAD_SETTINGS,
  ...COMPOSER_INPUT_SETTINGS,
  ...MODELS_SETTINGS,
  ...MINIMAL_OVERLAY_SETTINGS,
  ...SEARCH_SETTINGS,
  ...SETTINGS_UI_SETTINGS,
  ...APPROVALS_SETTINGS,
  ...ASK_SETTINGS,
  ...JOBS_SETTINGS,
  ...CORE_TOOL_SETTINGS,
  ...CENTER_SETTINGS,
  ...SUBSCRIPTION_SETTINGS,
  ...LEFTOVERS_SETTINGS,
  ...QUEUE_SETTINGS,
  ...MODEL_PRESET_SETTINGS,
  ...QUIT_SETTINGS,
  ...NOTIFICATION_SETTINGS,
  ...ENVIRONMENT_SETTINGS,
  ...SESSION_SETTINGS,
  ...APPEARANCE_SETTINGS,
  ...SCHEME_SETTINGS,
  ...GIT_SETTINGS,
  ...EDITORS_SETTINGS,
  ...SUBAGENTS_SETTINGS,
  ...PROFILES_SETTINGS,
  ...PROFILE_EDITOR_SETTINGS,
  ...IMPORT_SHEET_SETTINGS,
  ...SHEETS_SETTINGS,
  ...GRANTS_SETTINGS,
  ...DESTINATIONS_SETTINGS,
  ...PLUGIN_CREDENTIALS_SETTINGS,
  ...PLUGIN_EDITOR_SETTINGS,
  ...PLUGIN_SECRETS_SETTINGS,
  ...FORGE_SETUP_SETTINGS,
  ...TRACKER_SETUP_SETTINGS,
  ...HTTP_SETUP_SETTINGS,
  ...IMAGES_SETTINGS,
  ...AGENTS_SETTINGS,
  ...RUNTIME_SETTINGS,
  ...PROMPT_KNOB_SETTINGS,
  ...BACKGROUND_MODEL_SETTINGS,
  ...PLUGIN_GHOST_SETTINGS,
  ...HAR_SETTINGS,
  ...ANNOTATE_SETTINGS,
  ...ONBOARDING_SETTINGS,
  ...EMPTY_STATE_SETTINGS,
  ...LIBRARY_SETTINGS,
  ...HISTORY_SETTINGS,
  ...SWITCHING_SETTINGS,
  ...PROMPTS_SETTINGS,
  ...USAGE_SETTINGS,
  ...STATS_SETTINGS,
  ...FAILURE_SETTINGS,
  ...CHANGES_SETTINGS,
  ...CHANGES_REVIEW_SETTINGS,
  ...REPLAY_SETTINGS,
  ...COPY_SETTINGS,
  ...SLASH_COMMAND_SETTINGS,
  ...CONTEXT_VIEW_SETTINGS,
  ...FORK_SETTINGS,
  ...MESSAGE_ACTIONS_SETTINGS,
  ...PROMPT_HISTORY_SETTINGS,
  ...CONTEXT_MENU_SETTINGS,
  ...RECEIPTS_SETTINGS,
  ...ORIGINALS_SETTINGS,
  ...INSTRUCTIONS_SETTINGS,
  ...TOASTS_SETTINGS,
  ...UPDATE_SETTINGS,
  ...STUDIO_SETTINGS,
  ...TOUR_SETTINGS,
  ...FOCUS_SETTINGS,
  ...SPLIT_SETTINGS,
  ...PRIVACY_SETTINGS,
  ...STORAGE_SETTINGS,
  ...PROJECT_CONFIG_SETTINGS,
];
