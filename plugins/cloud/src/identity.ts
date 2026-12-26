import { pinTo, run, type Where, type Wanted } from "./cli.ts";
import { isProduction, type Configuration, type Provider } from "./config.ts";

/** Who a call acts as: what the status line shows and what the production pattern is tested on. */
export interface Identity {
  readonly provider: Provider;
  /** The profile, project or subscription name. */
  readonly label: string;
  /** The account id, when the client reported one. */
  readonly account: string;
  /** The signed-in user or role. */
  readonly user: string;
  readonly region: string;
  /** Whether the settings' production pattern matches any of the names. */
  readonly production: boolean;
}
export interface Target {
  readonly where: Where;
  readonly identity: Identity;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const obj = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** Remembers identities for `identitySeconds`; nothing runs on a timer. */
export class Identities {
  private readonly known = new Map<
    string,
    { at: number; identity: Omit<Identity, "production"> }
  >();
  constructor(private readonly now: () => number = Date.now) {}

  private key(where: Where) {
    return JSON.stringify([where.provider, where.account, where.region, where.configuration]);
  }

  /** What a successful `sts get-caller-identity` (or another full lookup) learned. */
  remember(config: Configuration, where: Where, identity: Omit<Identity, "production">): Identity {
    if (this.known.size > 64) this.known.clear();
    this.known.set(this.key(where), { at: this.now(), identity });
    return this.judged(config, identity);
  }

  /** The production flag follows the current settings, not those the identity was read under. */
  private judged(config: Configuration, identity: Omit<Identity, "production">): Identity {
    return {
      ...identity,
      production: isProduction(config, [identity.label, identity.account].join("\n")),
    };
  }

  /** The identity of a call's target, from the client's own configuration (no sign-in round trip). */
  async of(
    config: Configuration,
    where: Where,
    signal: AbortSignal | undefined,
    fresh = false,
  ): Promise<Identity> {
    const hit = this.known.get(this.key(where));
    if (!fresh && hit && this.now() - hit.at < config.identitySeconds * 1000)
      return this.judged(config, hit.identity);
    const env = process.env;
    let basic: Omit<Identity, "production">;
    if (where.provider === "aws")
      basic = {
        provider: "aws",
        label: where.account ?? (env["AWS_PROFILE"] || "default"),
        account: "",
        user: "",
        region: where.region ?? (env["AWS_REGION"] || env["AWS_DEFAULT_REGION"] || ""),
      };
    else if (where.provider === "gcloud") {
      const ran = await run(config, where, ["config", "list", "--format=json"], { signal });
      const view = obj(JSON.parse(ran.stdout || "{}"));
      const core = obj(view["core"]);
      basic = {
        provider: "gcloud",
        label: where.account ?? text(core["project"]),
        account: "",
        user: text(core["account"]),
        region: where.region ?? text(obj(view["compute"])["region"]),
      };
    } else {
      const ran = await run(config, where, ["account", "show", "--output", "json"], { signal });
      const view = obj(JSON.parse(ran.stdout || "{}"));
      basic = {
        provider: "az",
        label: text(view["name"]),
        account: text(view["id"]),
        user: text(obj(view["user"])["name"]),
        region: "",
      };
    }
    return this.remember(config, where, basic);
  }

  /** The target of a call: pins applied, identity and production flag known. */
  async target(
    config: Configuration,
    provider: Provider,
    wanted: Wanted,
    signal: AbortSignal | undefined,
    fresh = false,
  ): Promise<Target> {
    const where = pinTo(config, provider, wanted);
    return { where, identity: await this.of(config, where, signal, fresh) };
  }
}
