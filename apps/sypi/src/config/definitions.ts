import * as composer from "./domains/composer.ts";
import { GEM_SETTINGS } from "./domains/gem.ts";
import { UI_SETTINGS } from "./domains/ui.ts";
import { APPEARANCE_SETTINGS } from "./domains/appearance.ts";
import { EDITORS_SETTINGS } from "./domains/editors.ts";
import {
  keyAgents,
  keyAgentsStop,
  keyCheatsheet,
  keyLazygit,
  keyNvim,
  keyPaneFullscreen,
  keyQuit,
  keySplit,
  keySplitNarrower,
  keySplitWider,
  keyThemeNext,
  keyZen,
  KEY_ACTION_SETTINGS,
} from "./domains/keys.ts";
import { PANES_SETTINGS } from "./domains/panes.ts";
import {
  labelComposerPlaceholder,
  labelEmptyTranscript,
  labelStatusPlaceholder,
  labelTitle,
} from "./domains/labels.ts";
import { APPROVALS_SETTINGS } from "./domains/approvals.ts";
import { ASK_SETTINGS } from "./domains/ask.ts";
import { INTENT_SETTINGS } from "./domains/intent.ts";
import { TRANSCRIPT_EXTRAS_SETTINGS } from "./domains/transcript-extras.ts";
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
import { FORK_SETTINGS } from "./domains/fork.ts";
import { MESSAGE_ACTIONS_SETTINGS } from "./domains/message-actions.ts";
import { PROMPT_HISTORY_SETTINGS } from "./domains/prompt-history.ts";
import { CONTEXT_MENU_SETTINGS } from "./domains/context-menu.ts";
import { RECEIPTS_SETTINGS } from "./domains/receipts.ts";
import { ORIGINALS_SETTINGS } from "./domains/originals.ts";
import { INSTRUCTIONS_SETTINGS } from "./domains/instructions.ts";
import { HEADER_SETTINGS } from "./domains/header.ts";
import { STATUSLINE_SETTINGS } from "./domains/statusline.ts";
import { TODOS_SETTINGS } from "./domains/todos.ts";
import { GOAL_SETTINGS } from "./domains/goal.ts";
import { MODEL_PRESET_SETTINGS } from "./domains/model-presets.ts";
import { QUEUE_SETTINGS } from "./domains/queue.ts";
import { QUIT_SETTINGS } from "./domains/quit.ts";
import { LEFTOVERS_SETTINGS } from "./domains/leftovers.ts";
import { SUBSCRIPTION_SETTINGS } from "./domains/subscription.ts";
import { ENVIRONMENT_SETTINGS } from "./domains/environment.ts";
import { NOTIFICATION_SETTINGS } from "./domains/notifications.ts";
import { CHEATSHEET_SETTINGS } from "./domains/cheatsheet.ts";
import { PALETTE_SETTINGS } from "./domains/palette.ts";
import { MEMORY_SETTINGS } from "./domains/memory.ts";
import { EXTENSIONS_SETTINGS } from "./domains/extensions.ts";
import { MCP_SETTINGS } from "./domains/mcp.ts";
import { MCP_CONTEXT_SETTINGS } from "./domains/mcp-context.ts";
import { PLUGIN_VIEWS_SETTINGS } from "./domains/plugin-views.ts";
import { PLAN_MODE_SETTINGS } from "./domains/plan-mode.ts";
import { EXTENSION_OPS_SETTINGS } from "./domains/extension-ops.ts";
import { SKILLS_SETTINGS } from "./domains/skills.ts";
import { MODELS_SETTINGS } from "./domains/models.ts";
import { SEARCH_SETTINGS } from "./domains/search.ts";
import { SETTINGS_UI_SETTINGS } from "./domains/settings-ui.ts";
import { TOOLS_SETTINGS } from "./domains/tools.ts";
import { TOASTS_SETTINGS } from "./domains/toasts.ts";
import { STUDIO_SETTINGS } from "./domains/studio.ts";
import { TOUR_SETTINGS } from "./domains/tour.ts";
import { ZEN_SETTINGS } from "./domains/zen.ts";
import { SPLIT_SETTINGS } from "./domains/split.ts";
import { DIFF_SETTINGS } from "./domains/diff.ts";
import { IMAGES_SETTINGS } from "./domains/images.ts";
import { AGENTS_SETTINGS } from "./domains/agents.ts";
import { RUNTIME_SETTINGS } from "./domains/runtime-settings.ts";
import { HAR_SETTINGS } from "./domains/har.ts";
import { EMPTY_STATE_SETTINGS } from "./domains/empty-state.ts";
import { ONBOARDING_SETTINGS, onboardingDone } from "./domains/onboarding.ts";
import { PROFILES_SETTINGS, profilesActive } from "./domains/profiles.ts";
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
import { PLUGIN_SECRETS_SETTINGS } from "./domains/plugin-secrets.ts";
import {
  compactHeaderColumns,
  composition,
  condenseRows,
  density,
  dockMaxRows,
  dockMinRows,
  hintsOneRow,
  leftSidebarMinColumns,
  leftSidebarWidth,
  minTranscriptRows,
  rightSidebarMinColumns,
  rightSidebarWidth,
  todoMaxRows,
  todoSummaryBelowColumns,
  todosInSidebar,
} from "./domains/layout.ts";
import {
  actionsCommands,
  actionsKeymap,
  continueText,
  labelContinue,
  labelStop,
  labelStopFailed,
  labelStopped,
  labelStopping,
  toolHeartbeatMs,
  allowFiles,
  allowFileWrites,
  allowCommands,
  commandApproval,
} from "./domains/runtime.ts";
import { themeDirectory, themeId, themeOverrides } from "./domains/theme.ts";
import {
  transcriptAssistantLabel,
  transcriptBubblePaddingY,
  transcriptGutter,
  transcriptColumnWidth,
  transcriptBubbleWidth,
  transcriptCodeLineNumbers,
  transcriptCopyDetailsLabel,
  transcriptFailedTitle,
  transcriptBlockedTitle,
  transcriptRefusedTitle,
  transcriptNewSessionLabel,
  transcriptLimitTitle,
  transcriptContinueLabel,
  transcriptPackageRequestCollapsed,
  transcriptPackageRequestLabel,
  transcriptJumpLabel,
  transcriptRetryLabel,
  transcriptGroupReplies,
  transcriptGroupChunk,
  transcriptRoleLabels,
  transcriptSpacing,
  transcriptStyle,
  transcriptThinkingClosedGlyph,
  transcriptThinkingCollapsed,
  transcriptThinkingLabel,
  transcriptThinkingOpenGlyph,
  transcriptUserLabel,
} from "./domains/transcript.ts";
import { createRegistry } from "./registry.ts";

export { composer, onboardingDone, profilesActive };
export {
  compactHeaderColumns,
  composition,
  condenseRows,
  dockMaxRows,
  dockMinRows,
  hintsOneRow,
  minTranscriptRows,
  todoMaxRows,
  todoSummaryBelowColumns,
  todosInSidebar,
  actionsCommands,
  actionsKeymap,
  continueText,
  labelContinue,
  labelStop,
  labelStopFailed,
  labelStopped,
  labelStopping,
  toolHeartbeatMs,
  allowFiles,
  allowFileWrites,
  allowCommands,
  commandApproval,
  density,
  leftSidebarMinColumns,
  leftSidebarWidth,
  rightSidebarMinColumns,
  rightSidebarWidth,
  keyAgents,
  keyAgentsStop,
  keyLazygit,
  keyNvim,
  keyPaneFullscreen,
  keyQuit,
  keyThemeNext,
  labelComposerPlaceholder,
  labelEmptyTranscript,
  labelStatusPlaceholder,
  labelTitle,
  themeDirectory,
  themeId,
  themeOverrides,
  transcriptAssistantLabel,
  transcriptBubblePaddingY,
  transcriptGutter,
  transcriptColumnWidth,
  transcriptBubbleWidth,
  transcriptCodeLineNumbers,
  transcriptCopyDetailsLabel,
  transcriptFailedTitle,
  transcriptBlockedTitle,
  transcriptRefusedTitle,
  transcriptNewSessionLabel,
  transcriptLimitTitle,
  transcriptContinueLabel,
  transcriptPackageRequestCollapsed,
  transcriptPackageRequestLabel,
  transcriptJumpLabel,
  transcriptRetryLabel,
  transcriptGroupReplies,
  transcriptGroupChunk,
  transcriptRoleLabels,
  transcriptSpacing,
  transcriptStyle,
  transcriptThinkingClosedGlyph,
  transcriptThinkingCollapsed,
  transcriptThinkingLabel,
  transcriptThinkingOpenGlyph,
  transcriptUserLabel,
};

/** Every setting the client knows. A domain adds its definitions here. */
export const SETTINGS = createRegistry([
  themeId,
  themeDirectory,
  themeOverrides,
  density,
  composition,
  leftSidebarMinColumns,
  rightSidebarMinColumns,
  leftSidebarWidth,
  rightSidebarWidth,
  compactHeaderColumns,
  condenseRows,
  dockMaxRows,
  dockMinRows,
  hintsOneRow,
  minTranscriptRows,
  todoMaxRows,
  todoSummaryBelowColumns,
  todosInSidebar,
  ...GEM_SETTINGS,
  ...UI_SETTINGS,
  labelTitle,
  labelEmptyTranscript,
  labelComposerPlaceholder,
  labelStatusPlaceholder,
  keyThemeNext,
  keyQuit,
  ...STATUSLINE_SETTINGS,
  ...HEADER_SETTINGS,
  ...INTENT_SETTINGS,
  ...TRANSCRIPT_EXTRAS_SETTINGS,
  ...TODOS_SETTINGS,
  ...GOAL_SETTINGS,
  ...TOOLS_SETTINGS,
  ...DIFF_SETTINGS,
  ...PALETTE_SETTINGS,
  ...CHEATSHEET_SETTINGS,
  ...PANES_SETTINGS,
  keyAgents,
  keyAgentsStop,
  keyCheatsheet,
  keyLazygit,
  keyNvim,
  keyPaneFullscreen,
  keyZen,
  keySplit,
  keySplitWider,
  keySplitNarrower,
  ...KEY_ACTION_SETTINGS,
  ...MEMORY_SETTINGS,
  ...EXTENSIONS_SETTINGS,
  ...MCP_SETTINGS,
  ...MCP_CONTEXT_SETTINGS,
  ...PLUGIN_VIEWS_SETTINGS,
  ...PLAN_MODE_SETTINGS,
  ...EXTENSION_OPS_SETTINGS,
  ...SKILLS_SETTINGS,
  ...MODELS_SETTINGS,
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
  ...HAR_SETTINGS,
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
  ...FORK_SETTINGS,
  ...MESSAGE_ACTIONS_SETTINGS,
  ...PROMPT_HISTORY_SETTINGS,
  ...CONTEXT_MENU_SETTINGS,
  ...RECEIPTS_SETTINGS,
  ...ORIGINALS_SETTINGS,
  ...INSTRUCTIONS_SETTINGS,
  ...TOASTS_SETTINGS,
  ...STUDIO_SETTINGS,
  ...TOUR_SETTINGS,
  ...ZEN_SETTINGS,
  ...SPLIT_SETTINGS,
  ...Object.values(composer),
  transcriptAssistantLabel,
  transcriptBubblePaddingY,
  transcriptGutter,
  transcriptColumnWidth,
  transcriptBubbleWidth,
  transcriptCodeLineNumbers,
  transcriptCopyDetailsLabel,
  transcriptFailedTitle,
  transcriptBlockedTitle,
  transcriptRefusedTitle,
  transcriptNewSessionLabel,
  transcriptLimitTitle,
  transcriptContinueLabel,
  transcriptPackageRequestCollapsed,
  transcriptPackageRequestLabel,
  transcriptJumpLabel,
  transcriptRetryLabel,
  transcriptGroupReplies,
  transcriptGroupChunk,
  transcriptRoleLabels,
  transcriptSpacing,
  transcriptStyle,
  transcriptThinkingClosedGlyph,
  transcriptThinkingCollapsed,
  transcriptThinkingLabel,
  transcriptThinkingOpenGlyph,
  transcriptUserLabel,
  actionsKeymap,
  actionsCommands,
  toolHeartbeatMs,
  allowFiles,
  allowFileWrites,
  allowCommands,
  commandApproval,
  continueText,
  labelStop,
  labelStopping,
  labelStopped,
  labelContinue,
  labelStopFailed,
]);
