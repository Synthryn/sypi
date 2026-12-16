import { useEffect, useState, type ReactElement } from "react";
import type { ModelsSource, ProviderEntry } from "../../runtime/models.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { gap } from "../../ui/space.ts";
import { methodLabel } from "../models/login-sources.ts";
import type { OnboardingPage } from "./page.ts";
import { Btn, OptionCard } from "./parts.tsx";

/** The providers the runtime can sign in to; none when it cannot say. */
export async function signInProviders(models: ModelsSource): Promise<readonly ProviderEntry[]> {
  const listing = await models.providers();
  return listing.ok ? listing.providers : [];
}

/** shortcut: the first few providers, then the full sign-in sheet; upgrade when the step needs search. */
const SHOWN = 5;

/** The provider step's list: one card per provider, each opening its sign-in; "More providers" opens the sheet. */
export function ProviderList({
  page,
  action,
  phone,
  primary,
}: {
  readonly page: OnboardingPage;
  readonly action: string;
  readonly phone: boolean;
  readonly primary: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const [entries, setEntries] = useState<readonly ProviderEntry[]>([]);
  useEffect(() => {
    let live = true;
    void page.providers().then((found) => live && setEntries(found));
    return () => {
      live = false;
    };
  }, [page]);
  return (
    <div className={`flex flex-col ${gap(1)}`}>
      {entries.slice(0, SHOWN).map((entry) => (
        <OptionCard
          key={`${entry.id}-${entry.method ?? ""}`}
          testId={`onboarding-provider-${entry.id}`}
          chosen={false}
          dense
          title={entry.label}
          aside={methodLabel(entry, config.models)}
          onPress={() => void page.act(action, entry.id)}
        />
      ))}
      <div className={`flex flex-row items-center justify-center ${gap(1)}`}>
        <Btn
          testId="onboarding-action"
          variant={primary ? "primary" : "secondary"}
          label={text[phone ? "providerButton" : "providerButtonKeyed"] ?? ""}
          onPress={() => void page.act(action)}
        />
      </div>
    </div>
  );
}
