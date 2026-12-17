import type { ReactElement } from "react";

/**
 * Zen's cap: a padded label with half a cell of its fill each side (▐ ▌), so the cap reads as one
 * rounded chip and takes two cells more than its label. Square brackets take the half cells on ASCII.
 */
export function ZenCap({
  label,
  fill,
  ink,
  edge,
  ascii,
  testId,
  onPress,
}: {
  readonly label: string;
  readonly fill: string;
  readonly ink: string;
  readonly edge: string;
  readonly ascii: boolean;
  readonly testId?: string;
  readonly onPress: () => void;
}): ReactElement {
  return (
    <button
      data-testid={testId}
      className="shrink-0 flex flex-row whitespace-pre"
      onClick={onPress}
    >
      {!ascii && <span className={edge}>{"\u2590"}</span>}
      <span className={`${fill} ${ink}`}>{ascii ? `[${label}]` : ` ${label} `}</span>
      {!ascii && <span className={edge}>{"\u258c"}</span>}
    </button>
  );
}
