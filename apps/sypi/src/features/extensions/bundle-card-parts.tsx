import type { ReactElement } from "react";
import type { ExtensionBundle } from "../../runtime/extensions.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import type { Bundles } from "./bundles.ts";
import { Button } from "../../ui/button.tsx";
import { Rounded } from "../../ui/rounded.tsx";
import { Row } from "./kit.tsx";
import { fill } from "../../text/template.ts";

// The pieces of a bundle card: its icon tile, its state marker and its Remove row.

/** The square tile a bundle's glyph sits centred in: the same size on every card. */
export function IconTile({
  glyph,
  chosen,
}: {
  readonly glyph: string;
  readonly chosen: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <Rounded
      fill={chosen ? "bg-accent text-on-accent" : "bg-raised text-accent"}
      radius="rounded-control"
      pad=""
      cellPad=""
      frame="w-[7ch] shrink-0"
      className="flex flex-row items-center justify-center"
      style={{ height: "3rem" }}
    >
      <span className={theme.typography.strong}>{glyph}</span>
    </Rounded>
  );
}

/** The marker at the end of a card's title row: installed, partly installed, or whether it is picked. */
export function BundleMarker({
  done,
  total,
  chosen,
}: {
  readonly done: number;
  readonly total: number;
  readonly chosen: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  if (done === total) return <Chip tone="success" text={text["bundleInstalled"] ?? ""} />;
  if (done > 0)
    return <Chip tone="warning" text={fill(text["bundlePartial"] ?? "", { done, total })} />;
  return (
    <span className={`shrink-0 ${chosen ? "text-accent" : "text-subtle"}`}>
      {chosen ? text["optionOn"] : text["optionOff"]}
    </span>
  );
}

/** Remove, or the question that confirms it: the one action row of an installed bundle. */
export function BundleRemoveRow({
  bundle,
  bundles,
  confirming,
}: {
  readonly bundle: ExtensionBundle;
  readonly bundles: Bundles;
  readonly confirming: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  return (
    <Row>
      {confirming ? (
        <>
          <span className="text-warning break-words">
            {fill(text["bundleRemoveQuestion"] ?? "", { title: bundle.title })}
          </span>
          <Button
            size="compact"
            variant="destructive"
            label={text["bundleRemoveYes"] ?? ""}
            onPress={() => void bundles.remove(bundle.id)}
          />
          <Button
            size="compact"
            variant="cancel"
            label={text["bundleBack"] ?? ""}
            onPress={bundles.cancelRemove}
          />
        </>
      ) : (
        <Button
          size="compact"
          variant="secondary"
          icon="trash"
          iconOnly={false}
          label={text["bundleRemove"] ?? ""}
          onPress={() => void bundles.remove(bundle.id)}
        />
      )}
    </Row>
  );
}

/**
 * One bundle: an icon tile, its title, one line of what it is for and how many plugins it adds.
 * Picked, it takes the selection tint; the keyboard cursor is its border. Review lists its plugins.
 */
