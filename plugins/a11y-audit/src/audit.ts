import { INFO, rank } from "./catalog.ts";
import { evaluateInPage } from "./cdp.ts";
import type { Configuration } from "./config.ts";
import { detectEngine, INSTALL_HINT, Refusal } from "./engine.ts";
import { CHECK_IDS, pageScript } from "./page/script.ts";
import { parseReport, type Report } from "./report.ts";
import { allowedAddress, type Target } from "./target.ts";

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 3000;

/** The rules a run checks: those the settings leave on at or above the least impact wanted. */
export const rulesFor = (config: Configuration) =>
  CHECK_IDS.filter((id) => {
    const info = INFO.get(id);
    return (
      info !== undefined &&
      !config.disabledRules.includes(id) &&
      rank(info.impact) <= rank(config.minImpact)
    );
  });

/** Audits one page in a local headless browser. */
export async function audit(
  target: Target,
  config: Configuration,
  remainingMs: number,
  signal: AbortSignal,
): Promise<Report> {
  const engine = detectEngine(config.engine, config.pathFolders);
  if (!engine) throw new Refusal(`No browser to audit with. ${INSTALL_HINT}`);
  const rules = rulesFor(config);
  const text = await evaluateInPage(engine, {
    url: target.url,
    width: config.viewportWidth,
    height: config.viewportHeight,
    settleMs: config.settleSeconds * 1000,
    timeoutMs: Math.max(1000, Math.min(config.timeoutSeconds * 1000, remainingMs - MARGIN_MS)),
    script: pageScript({
      rules,
      nodes: config.nodesPerRule,
      snippet: config.snippetChars,
      contrastNormal: config.contrastNormal / 10,
      contrastLarge: config.contrastLarge / 10,
    }),
    signal,
  });
  const report = parseReport(text, target.label, rules.length, config);
  // The page may have sent the browser elsewhere; what was judged must be what was asked for.
  const moved = target.url.startsWith("file:")
    ? report.url !== target.url
    : !allowedAddress(report.url, config);
  if (moved)
    throw new Refusal(`The page went to ${report.url.slice(0, 200)}, which was not audited.`);
  return report;
}
