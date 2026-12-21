import { brave } from "./brave.ts";
import { duckduckgo } from "./duckduckgo.ts";
import { ecosia } from "./ecosia.ts";
import { exa } from "./exa.ts";
import { firecrawl } from "./firecrawl.ts";
import { hackernews } from "./hackernews.ts";
import { jina } from "./jina.ts";
import { kagi } from "./kagi.ts";
import { marginalia } from "./marginalia.ts";
import { parallel } from "./parallel.ts";
import { perplexity } from "./perplexity.ts";
import { searxng } from "./searxng.ts";
import { startpage } from "./startpage.ts";
import { serper } from "./serper.ts";
import { tavily } from "./tavily.ts";
import { yacy } from "./yacy.ts";
import type { Engine, EngineId } from "./shared.ts";

export { ENGINE_IDS, RECENCIES } from "./shared.ts";
export type { Engine, EngineId, Hit, Recency } from "./shared.ts";

export const ENGINES: Readonly<Record<EngineId, Engine>> = {
  searxng,
  tavily,
  exa,
  brave,
  kagi,
  duckduckgo,
  jina,
  perplexity,
  firecrawl,
  parallel,
  hackernews,
  startpage,
  ecosia,
  marginalia,
  yacy,
  serper,
};
