import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ProviderEntry } from "../../runtime/models.ts";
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
      label: fill(text.signOutItem, { provider: provider.label, account: account.accountId }),
      keywords: provider.id,
    })),
  );
  return [
    { id: "signedIn", title: text.groupSignedIn, items: signedIn },
    {
      id: "providers",
      title: text.groupProviders,
      items: providers.map((provider) => ({
        id: signInId(provider),
        label: provider.label,
        description: provider.refusal ?? text[FLOW_LABEL[provider.flow]],
        keywords: provider.id,
        isDisabled: provider.refusal !== undefined,
      })),
    },
  ].filter((source) => source.items.length > 0);
}
