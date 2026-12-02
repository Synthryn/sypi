import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ProviderEntry } from "../../runtime/models.ts";
import { rank } from "../palette/scopes.ts";
import { fill } from "../../text/template.ts";
import { signInId } from "./model.ts";

const FLOW_LABEL = {
  oauth: "flowOauth",
  "device-code": "flowDevice",
  agent: "flowAgent",
  "api-key": "flowApiKey",
  keyless: "flowKeyless",
  cloud: "flowCloud",
} as const;

export function providerSources(providers: readonly ProviderEntry[], text: ModelsConfig) {
  const signedIn = providers.flatMap((provider) =>
    provider.accounts.map((account) => ({
      id: `${signInId(provider)}:${account.credentialId}`,
      // Credential ids differ per home: the row is named by provider flow and account.
      testKey: `${signInId(provider)}:${account.accountId}`,
      label: fill(text.signOutItem, { provider: provider.label, account: account.accountId }),
      keywords: provider.id,
    })),
  );
  return [
    {
      id: "signedIn",
      rowPrefix: "provider-signout",
      title: text.groupSignedIn,
      // Only on an empty search or one that asks to sign out: searching a provider by name and
      // pressing Enter must open that provider, never sign its account out.
      items: (query: string) => {
        const asked = query.trim().toLowerCase();
        if (asked === "") return signedIn;
        const verb = text.signOutVerb.toLowerCase();
        if (verb.startsWith(asked)) return signedIn;
        return asked.startsWith(verb) ? rank(signedIn, asked) : [];
      },
    },
    {
      id: "providers",
      rowPrefix: "provider-row",
      title: text.groupProviders,
      items: providers.map((provider) => ({
        id: signInId(provider),
        label: provider.label,
        description: provider.refusal ?? text[FLOW_LABEL[provider.flow]],
        keywords: provider.id,
        isDisabled: provider.refusal !== undefined,
      })),
    },
  ].filter((source) =>
    typeof source.items === "function" ? signedIn.length > 0 : source.items.length > 0,
  );
}
