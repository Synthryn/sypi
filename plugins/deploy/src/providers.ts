import type { Cli } from "./cli.ts";
import { cloudflare } from "./cloudflare.ts";
import type { Configuration } from "./config.ts";
import { fly } from "./fly.ts";
import type { Net } from "./host.ts";
import type { Action, Deployment, Lines, Listing, Project, ProviderId } from "./models.ts";
import { netlify } from "./netlify.ts";
import { vercel } from "./vercel.ts";

/** What a provider needs: its API (through consented destinations), its CLI and the settings. */
export interface Context {
  readonly net: Net;
  readonly cli: Cli;
  readonly config: Configuration;
}

export interface Provider {
  /** The actions this provider can run, behind the person's approval. */
  readonly actions: readonly Action[];
  /** Newest first. */
  list(context: Context, project: Project): Promise<Listing>;
  logs(context: Context, project: Project, deployment: Deployment): Promise<Lines>;
  /** Runs an action; returns a sentence saying what the provider accepted. */
  act(context: Context, project: Project, action: Action, deployment: Deployment): Promise<string>;
}

export const PROVIDER: Readonly<Record<ProviderId, Provider>> = {
  vercel,
  netlify,
  fly,
  cloudflare,
};
