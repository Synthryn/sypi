import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ProviderEntry } from "../../runtime/models.ts";
import type { IconId } from "../../theme/tokens.ts";
import type { PaletteSource } from "../palette/results.ts";
import { rank } from "../palette/scopes.ts";
import { fill } from "../../text/template.ts";
import type { CustomFileView } from "./login-custom-file.ts";
import { signInId } from "./model.ts";

const FLOW_LABEL = {
  oauth: "flowOauth",
  "device-code": "flowDevice",
  agent: "flowAgent",
  "api-key": "flowApiKey",
  keyless: "flowKeyless",
  cloud: "flowCloud",
} as const;

/** How `provider` signs in, in words: its refusal when the runtime cannot yet, else its flow. */
export const methodLabel = (provider: ProviderEntry, text: ModelsConfig): string =>
  provider.refusal ?? text[FLOW_LABEL[provider.flow]];

const info = (id: string, label: string, description?: string, icon: IconId = "info") => ({
  id,
  icon,
  label,
  ...(description === undefined ? {} : { description }),
  isDisabled: true,
});

/** The providers file's status, problems and the two actions; empty while the file is off. */
function customFileSource(view: CustomFileView, text: ModelsConfig): PaletteSource[] {
  const { file, error, note } = view;
  if (file?.enabled !== true && error === undefined) return [];
  const rows =
    file?.enabled === true
      ? [
          info(
            "status",
            fill(text.customFileStatus, { count: String(file.loaded.length) }),
            file.path,
          ),
          ...file.problems.map((problem, index) =>
            info(
              `problem:${index}`,
              fill(text.customFileProblem, { problem }),
              undefined,
              "warning",
            ),
          ),
          ...(note === undefined ? [] : [info("note", note)]),
          {
            id: "reload",
            icon: "mode" as const,
            label: text.customFileReload,
            description: text.customFileReloadHint,
            keywords: "providers file reload",
          },
          {
            id: "open",
            icon: "attach" as const,
            label: text.customFileOpen,
            keywords: "providers file open edit",
          },
        ]
      : [];
  if (error !== undefined) rows.unshift(info("error", error, undefined, "danger"));
  return [
    { id: "customFile", rowPrefix: "custom-file-row", title: text.groupCustomFile, items: rows },
  ];
}

export function providerSources(
  providers: readonly ProviderEntry[],
  text: ModelsConfig,
  customFile: CustomFileView,
): PaletteSource[] {
  const signedIn = providers.flatMap((provider) =>
    provider.accounts.map((account) => ({
      id: `${signInId(provider)}:${account.credentialId}`,
      // Credential ids differ per home: the row is named by provider flow and account.
      testKey: `${signInId(provider)}:${account.accountId}`,
      label: fill(text.signOutItem, { provider: provider.label, account: account.accountId }),
      ...(account.active === true ? { description: text.signOutActive } : {}),
      keywords: provider.id,
    })),
  );
  const sources: PaletteSource[] = [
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
        description: methodLabel(provider, text),
        keywords: provider.id,
        isDisabled: provider.refusal !== undefined,
      })),
    },
  ];
  const shown = sources.filter((source) =>
    typeof source.items === "function" ? signedIn.length > 0 : source.items.length > 0,
  );
  const custom = customFileSource(customFile, text);
  // Problems come first, where they are seen; a healthy file stays below the providers.
  const urgent = customFile.error !== undefined || (customFile.file?.problems.length ?? 0) > 0;
  return urgent ? [...custom, ...shown] : [...shown, ...custom];
}
