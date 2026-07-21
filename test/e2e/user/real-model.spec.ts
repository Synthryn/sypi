/**
 * real-model.spec — Tier-C: the SAME pty driver against a REAL provider, so the
 * manual checklist's "does a real-model session boot and stay drivable" pass is
 * automated.
 *
 * Gated: `describe.skipIf(!OPENROUTER_API_KEY)` — it never runs (and never fails)
 * in CI without a key. The key's value is read by pi from the environment at
 * request time (`$OPENROUTER_API_KEY` in models.json), never hardcoded here.
 *
 * The assertion is a UI INVARIANT only — that a board renders against the
 * real-provider session (per the ticket's "card rendered, board opened" list),
 * never the model's prose. A board open is chosen deliberately over asserting a
 * chat reply: a real turn's success depends on the account's model routing (an
 * environment concern), whereas the invariant under test here is that the real
 * OpenRouter provider + key resolve into a working, drivable session. Cost is
 * zero (no turn), the model is the cheapest configured with `maxTokens` clamped,
 * boot is wall-clock capped, and the test opts into `retry: 1`.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { TerminalSession } from "./driver.ts";
import {
  hasOpenRouterKey,
  openrouterModels,
  seedAgentDir,
  startPiSession,
  stopPiSession,
  writeArtifacts,
  type AgentEnv,
} from "./fixtures.ts";

// Cheap, widely-available default; override with E2E_REAL_MODEL if needed.
const REAL_MODEL = process.env["E2E_REAL_MODEL"] ?? "openai/gpt-4o-mini";
const MAX_TOKENS = 32;
const BOOT_CAP_MS = 60_000;

describe.skipIf(!hasOpenRouterKey())("real model (Tier-C, gated)", () => {
  let env: AgentEnv;
  let session: TerminalSession;

  beforeAll(async () => {
    env = seedAgentDir({
      extensions: ["jardopi-effort"],
      models: openrouterModels(REAL_MODEL, MAX_TOKENS),
      profile: { name: "personal", model: `openrouter/${REAL_MODEL}` },
    });
    // NOT offline — the real provider config + key must resolve over the network
    // for the model to be selectable — but the update banner stays suppressed
    // (PI_SKIP_VERSION_CHECK is always set in startPiSession).
    session = await startPiSession(env, {
      model: `openrouter/${REAL_MODEL}`,
      spawnTimeoutMs: BOOT_CAP_MS,
    });
    // The footer names the real model — proof the provider + key resolved.
    await session.waitForText(REAL_MODEL.split("/").pop() ?? REAL_MODEL, {
      message: "the real-model footer",
      timeoutMs: BOOT_CAP_MS,
    });
  }, BOOT_CAP_MS + 10_000);

  afterAll(async () => {
    if (session !== undefined) await stopPiSession(session);
    if (env !== undefined) env.cleanup();
  });

  test(
    "a board renders against the real-provider session (UI invariant only)",
    { retry: 1 },
    async () => {
      session.run("/effort");
      try {
        // The picker's "off" row is present for any model (reasoning or not).
        await session.waitForText("No extended thinking", { message: "the /effort picker" });
      } catch (error) {
        writeArtifacts("real-model-board", session);
        throw error;
      }
      // Board opened against a live real-model session — never model prose.
      expect(session.screen()).toContain("No extended thinking");
      session.press("escape");
    },
  );
});
