import type { UISemantics, UIStyle } from "@sytui/jsx";

export function mergeDialogStyle(style: UIStyle | undefined, narrow: boolean): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction: "column",
      ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
    },
    interaction: { ...style?.interaction, focusable: true },
  };
}

export function dialogSemantics(
  source: UISemantics | undefined,
  label: string,
  description: string | undefined,
): UISemantics {
  return Object.freeze({
    role: "dialog",
    name: source?.name ?? label,
    ...(description === undefined && source?.description === undefined
      ? {}
      : { description: description ?? source?.description }),
    ...(source?.value === undefined ? {} : { value: source.value }),
    ...(source?.relationships === undefined ? {} : { relationships: source.relationships }),
    ...(source?.live === undefined ? {} : { live: source.live }),
    ...(source?.sensitive === undefined ? {} : { sensitive: source.sensitive }),
    ...(source?.state === undefined ? {} : { state: source.state }),
  });
}
