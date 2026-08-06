import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * Guards law 13 (user-facing messages are lowercase, no trailing period,
 * "…" not "...") and the house dismiss/activate legend verbs (esc "close",
 * enter "open") on surfaces that have no dedicated component test to pin
 * their rendered output against. Each entry lists the fixed strings the
 * source must still contain and the Title-Case/period/ellipsis/stale-verb
 * spellings it must never regress to.
 */
const SURFACES: ReadonlyArray<{
  readonly path: string;
  readonly mustContain: readonly string[];
  readonly mustNotMatch: RegExp;
}> = [
  {
    path: "../src/modes/interactive/components/status-indicator.ts",
    mustContain: [
      "`retrying (${attempt}/${maxAttempts}) in ${seconds}s … (",
      "`compacting context … ${cancelHint}`",
      "`summarizing branch … (",
    ],
    mustNotMatch:
      /Retrying \(|Compacting context\.\.\.|Summarizing branch\.\.\.|Auto-compacting\.\.\./u,
  },
  {
    path: "../src/modes/interactive/components/model-selector.ts",
    mustContain: [
      "only showing models from configured providers; use /login to add providers",
      "model refresh timed out; showing cached models",
      "could not refresh ${result.errors.keys().next().value}; showing cached models",
      "model catalogs refreshed",
      "`  model: ${selected.model.name}`",
    ],
    mustNotMatch:
      /Only showing models|Model refresh timed out|Could not refresh|Model catalogs refreshed\.|Model Name:/u,
  },
  {
    path: "../src/modes/interactive/login-flow.ts",
    mustContain: [
      "sign in with an account",
      "sign in with an API key",
      "no login methods available",
      "select authentication method",
      "no stored credentials to remove;",
      "logged out of ${providerOption.name}",
      "removed stored API key for ${providerOption.name}; environment variables",
      "logout failed:",
      "logged in to ${providerName}",
      "waiting for authentication …",
      "failed to save API key for ${providerName}",
      "failed to login to ${providerName}",
    ],
    mustNotMatch:
      /Sign in with an|No login methods|Select authentication method|No stored credentials|Logged out of|Logout failed|Logged in to|Saved API key for|Waiting for authentication\.\.\.|Failed to save API key|Failed to login to/u,
  },
  {
    path: "../src/modes/interactive/command-handlers.ts",
    mustContain: [
      "usage: /import <path.jsonl>",
      "no agent messages to copy yet",
      '`${theme.bold("session info")}',
      '"cache re-billed:"',
      'title: "name this session"',
      '"session name unchanged"',
    ],
    mustNotMatch:
      /Usage: \/import|No agent messages|Session Info|Cache Re-billed:|Name this session|Session name unchanged/u,
  },
  {
    // The command palette (autocomplete inline hints) is driven straight off
    // `description`; a Title-Case regression here is visible on every /command
    // row, not just one surface.
    path: "../src/core/command-manifest.ts",
    mustContain: [
      'description: "run a coding task"',
      'description: "change settings"',
      'description: "name this session"',
    ],
    mustNotMatch: /description: ["`][A-Z]/u,
  },
  {
    // showError/showWarning own the literal "error:"/"warning:" prefix on
    // every notice in the chat transcript; a regression here recapitalizes
    // the single most-seen notice prefix in the app.
    path: "../src/modes/interactive/interactive-mode.ts",
    mustContain: ['theme.fg("error", `error: ${errorMessage}`)', "`warning: ${warningMessage}`"],
    mustNotMatch: /theme\.fg\("error", `Error: |theme\.fg\("warning", `Warning: /u,
  },
  {
    path: "../src/modes/interactive/components/oauth-selector.ts",
    mustContain: [
      "no providers available",
      "no providers logged in; use /login first",
      "no matching providers",
    ],
    mustNotMatch: /No providers available|No providers logged in|No matching providers/u,
  },
  {
    path: "../src/modes/interactive/components/user-message-selector.ts",
    mustContain: ["`  message ${position} of ${this.messages.length}`"],
    mustNotMatch: /`  Message \$\{position\}/u,
  },
  {
    // `new Error("Login cancelled")` is an internal sentinel compared exactly
    // in login-flow.ts, not user-facing text, so it keeps its historical
    // spelling; only the shown `onComplete` message and dialog text are guarded.
    path: "../src/modes/interactive/components/login-dialog.ts",
    mustContain: [
      "`login to ${providerName}`",
      'this.onComplete(false, "login cancelled")',
      "`enter code: ${withoutControlCharacters(info.userCode)}`",
    ],
    mustNotMatch:
      /`Login to \$\{providerName\}`|onComplete\(false, "Login cancelled"\)|Enter code:/u,
  },
  {
    path: "../src/modes/interactive/components/bash-execution.ts",
    mustContain: ["`running … (", "output truncated; full output:"],
    mustNotMatch: /Running\.\.\.|Output truncated\. Full/u,
  },
  {
    path: "../src/modes/interactive/components/tree-selector.ts",
    mustContain: ["label (empty to remove):", "type to search:"],
    mustNotMatch: /Label \(empty to remove\)|Type to search:/u,
  },
  {
    path: "../src/modes/interactive/components/trust-selector.ts",
    mustContain: [
      '"project trust"',
      "saved decision:",
      "current session:",
      'keyHint("tui.select.cancel", "close")',
    ],
    mustNotMatch:
      /"Project trust"|Saved decision:|Current session:|"tui\.select\.cancel", "cancel"\)/u,
  },
  {
    // No dedicated component test exists for this file; guard the esc verb
    // directly against source so it cannot drift back to "cancel".
    path: "../src/modes/interactive/components/report-workspace.ts",
    mustContain: [
      "ctrl-p preview · ctrl-s save · esc close",
      "↑↓ choose · ctrl-p preview · ctrl-s save · esc close",
    ],
    mustNotMatch: /ctrl-s save · esc cancel|arrows choose/u,
  },
  {
    path: "../src/modes/interactive/components/composer-editor.ts",
    mustContain: ["tab choose  enter select  esc close"],
    mustNotMatch: /enter use {2}esc cancel/u,
  },
  {
    path: "../src/modes/interactive/components/show-images-selector.ts",
    mustContain: ["↑↓ move  enter select  esc close"],
    mustNotMatch: /up\/down select {2}enter apply|up\/down move/u,
  },
  {
    // Category labels shown beside the already-lowercase pane titles
    // ("settings · categories" / "settings · profiles").
    path: "../src/modes/interactive/components/settings-catalog.ts",
    mustContain: ['profiles: "profiles",', 'models: "models & providers",'],
    mustNotMatch: /profiles: "Profiles"|models: "Models & providers"|appearance: "Appearance"/u,
  },
  {
    path: "../src/modes/interactive/components/settings-rows.ts",
    mustContain: ['label: "profiles",', 'label: "auto-resize images",'],
    mustNotMatch:
      /label: "Profiles"|label: "Auto-resize images"|label: "Models"|label: "Appearance"/u,
  },
  {
    path: "../src/modes/interactive/components/settings-extension-rows.ts",
    mustContain: ['label: "installed extensions",'],
    mustNotMatch: /label: "Installed extensions"/u,
  },
  {
    path: "../src/modes/interactive/components/settings-permission-rows.ts",
    mustContain: ['label: "add path rule",', 'label: "add permission rule",'],
    mustNotMatch: /label: "Add path rule"|label: "Add permission rule"/u,
  },
  {
    path: "../src/modes/interactive/components/settings-models.ts",
    mustContain: ['label: "refresh models",'],
    mustNotMatch: /label: "Refresh models"/u,
  },
  {
    path: "../src/modes/interactive/components/settings-usage.ts",
    mustContain: ['label: "refresh usage",'],
    mustNotMatch: /label: "Refresh usage"/u,
  },
  {
    path: "../src/modes/interactive/components/settings-submenus.ts",
    mustContain: ['description: "warn when Anthropic subscription auth may use paid extra usage",'],
    mustNotMatch: /description: "Warn when Anthropic/u,
  },
];

describe("interactive-mode house style", () => {
  for (const surface of SURFACES) {
    test(`${surface.path} keeps law-13 message casing`, () => {
      const source = readFileSync(new URL(surface.path, import.meta.url), "utf8");
      for (const fixed of surface.mustContain) {
        expect(source, `${surface.path} should still contain ${JSON.stringify(fixed)}`).toContain(
          fixed,
        );
      }
      expect(source, surface.path).not.toMatch(surface.mustNotMatch);
    });
  }
});
