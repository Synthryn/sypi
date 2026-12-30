import type { ReactElement } from "react";
import { Checkbox } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { RECOMMENDED_MODEL_SOURCES } from "../../../../../packages/runtime/src/providers/_catalogs/types.ts";
import type { OnboardingPage } from "./page.ts";

/** The public catalogs; the provider's own list is always on and not one of them. */
const CATALOGS = RECOMMENDED_MODEL_SOURCES.filter((source) => source !== "provider");

/**
 * The provider step's optional switch for the public model catalogs, under Sign in. It flips every
 * catalog at once; when only some are on it shows how many, and flipping it turns on the rest.
 */
export function CatalogsRow({
  page,
  phone,
}: {
  readonly page: OnboardingPage;
  /** A phone has no keys, so the label does not name one. */
  readonly phone: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const count = CATALOGS.filter((source) => config.models.sources.includes(source)).length;
  const partial = count > 0 && count < CATALOGS.length;
  const label = text[phone ? "catalogsLabel" : "catalogsLabelKeyed"] ?? "";
  return (
    <div data-testid="onboarding-catalogs" className="flex flex-col items-start">
      <Checkbox
        // The library fills an empty box with the hairline colour, which is lost on a dark page.
        className={({ defaultClassName }) =>
          `${defaultClassName ?? ""} [--color-border:var(--color-border-solid)]`
        }
        aria-label={text["catalogsLabel"] ?? ""}
        isSelected={count === CATALOGS.length}
        isIndeterminate={partial}
        onChange={() => page.toggleCatalogs()}
      >
        {partial
          ? `${label}  ${fill(text["catalogsPartial"] ?? "", { count, total: CATALOGS.length })}`
          : label}
      </Checkbox>
      <span className="text-subtle break-words pl-col-3">{text["catalogsBody"] ?? ""}</span>
    </div>
  );
}
