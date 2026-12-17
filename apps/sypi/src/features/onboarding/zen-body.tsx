import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import type { Flow } from "./flow.ts";
import type { OnboardingPage } from "./page.ts";
import { ZenIntro } from "./zen-intro.tsx";
import { ZenPara } from "./zen-parts.tsx";
import { ZenBundles, ZenDone, ZenGrants, ZenImport } from "./zen-rest.tsx";
import { ZenProvider, ZenTheme } from "./zen-steps.tsx";

/** The steps whose title and text sit at the left; the others are centred. */
const LEFT = ["theme", "provider", "bundles"];

/** A Zen step below the header: its title, then its own body. */
export function ZenBody({
  page,
  id,
  flow,
  current,
  action,
  signedIn,
  modelChosen,
}: {
  readonly page: OnboardingPage;
  readonly id: string;
  readonly flow: Flow;
  readonly current: string;
  readonly action: string | undefined;
  readonly signedIn: string | undefined;
  readonly modelChosen: string | undefined;
}): ReactElement {
  const text = useEnvironment().config.onboarding.text;
  if (id === "welcome") return <ZenIntro />;
  return (
    <>
      <ZenPara bold center={!LEFT.includes(id)}>
        {text[`${id}Title`] ?? id}
      </ZenPara>
      <span> </span>
      {id === "theme" && <ZenTheme page={page} current={current} />}
      {id === "provider" && action !== undefined && (
        <ZenProvider page={page} action={action} signedIn={signedIn} modelChosen={modelChosen} />
      )}
      {id === "bundles" && <ZenBundles page={page} />}
      {id === "import" && <ZenImport page={page} flow={flow} />}
      {id === "grants" && <ZenGrants page={page} flow={flow} />}
      {id === "done" && <ZenDone page={page} flow={flow} current={current} signedIn={signedIn} />}
    </>
  );
}
