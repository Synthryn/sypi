import { useEffect, useState, type ReactElement, type RefObject } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { ModelsSource, ProviderEntry } from "../../runtime/models.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { SearchField } from "../../ui/index.ts";
import { Button } from "../../ui/button.tsx";
import { gap } from "../../ui/space.ts";
import { methodLabel } from "../models/login-sources.ts";
import { signInId } from "../models/model.ts";
import type { OnboardingPage } from "./page.ts";
import { Accordion } from "./accordion.tsx";
import { FitScroll } from "./fit-scroll.tsx";

/** The providers the runtime can sign in to; none when it cannot say. */
export async function signInProviders(models: ModelsSource): Promise<readonly ProviderEntry[]> {
  const listing = await models.providers();
  return listing.ok ? listing.providers : [];
}

/** The provider step's list: one card per provider, each opening its sign-in; "More providers" opens the sheet. */
export function ProviderList({
  page,
  action,
  phone,
  primary,
  button,
  searchRef,
}: {
  readonly page: OnboardingPage;
  readonly action: string;
  readonly phone: boolean;
  readonly primary: boolean;
  /** Draw the Sign in button under the rows. */
  readonly button: boolean;
  readonly searchRef: RefObject<DirectHandle | null>;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const [entries, setEntries] = useState<readonly ProviderEntry[]>([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void page.providers().then((found) => live && setEntries(found));
    return () => {
      live = false;
    };
  }, [page]);
  const list = (
    <>
      {entries
        .filter((entry) =>
          `${entry.label} ${entry.id}`.toLowerCase().includes(query.trim().toLowerCase()),
        )
        .map((entry) => {
          // Unique per way of signing in: rows sharing a key outlive the filter that drops them.
          const key = signInId(entry);
          return (
            <Accordion
              key={key}
              testId={`onboarding-provider-${entry.id}`}
              open={open === key}
              title={entry.label}
              sub={methodLabel(entry, config.models)}
              onToggle={() => setOpen(open === key ? undefined : key)}
            >
              <Button
                refocus
                testId={`onboarding-provider-${entry.id}-signin`}
                label={text["providerButton"] ?? "Sign in"}
                onPress={() => void page.act(action, entry.id)}
              />
            </Accordion>
          );
        })}
    </>
  );
  return (
    <div className={`flex flex-col ${button ? "" : "flex-1 min-h-0"} ${gap(1)}`}>
      <SearchField
        testId="onboarding-provider-search"
        label="Search providers"
        placeholder="Search providers"
        value={query}
        onChange={setQuery}
        fieldRef={searchRef}
        onSubmit={() => void page.next()}
        onKeyDown={(event) => {
          // With nothing typed there is no caret to move: the arrows walk the steps, as elsewhere.
          if (query !== "" || event.modifiers.length > 0) return;
          if (event.key === "ArrowRight") void page.next();
          else if (event.key === "ArrowLeft") page.back();
          else return;
          event.preventDefault();
        }}
      />
      {button ? list : <FitScroll>{list}</FitScroll>}
      {button && (
        <div className={`flex flex-row items-center ${gap(1)}`}>
          <Button
            refocus
            testId="onboarding-action"
            variant={primary ? "primary" : "secondary"}
            label={text[phone ? "providerButton" : "providerButtonKeyed"] ?? ""}
            onPress={() => void page.act(action)}
          />
        </div>
      )}
    </div>
  );
}

export const hasAccount = async (...args: Parameters<typeof signInProviders>): Promise<boolean> =>
  (await signInProviders(...args)).some((entry) => entry.accounts.length > 0);
