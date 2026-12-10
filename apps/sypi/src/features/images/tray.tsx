import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { type ImageAttachment, type ImageIntake } from "./intake.ts";
import { ImageView, undrawable } from "./view.tsx";
import { Button } from "../../ui/button.tsx";
import { fill } from "../../text/template.ts";
import { Capped, LESS_ONE_CELL } from "../../ui/rounded.tsx";

const NONE: readonly ImageAttachment[] = [];

function Chip({
  image,
  onRemove,
}: {
  readonly image: ImageAttachment;
  readonly onRemove: () => void;
}): ReactElement {
  const { config, theme, graphics } = useEnvironment();
  const t = config.images;
  const { gap } = theme.spacing[config.density];
  const thumbnail = graphics && t.enabled && undrawable(image, t) === undefined;
  return (
    <Capped
      fill="bg-surface"
      radius="rounded-control"
      pad="px-1"
      capPad={LESS_ONE_CELL["px-1"] ?? "px-0"}
      className={`flex flex-row items-center ${gap}`}
    >
      {thumbnail && (
        <div className="shrink-0">
          <ImageView image={image} columns={t.chipColumns} rows={t.chipRows} />
        </div>
      )}
      <span className="text-subtle">
        {fill(t.chip, {
          name: image.name,
          width: image.width ?? t.unknownSize,
          height: image.height ?? t.unknownSize,
        })}
      </span>
      <Button
        label={t.chipRemove}
        variant="quiet"
        size="compact"
        iconOnly={false}
        className="text-accent"
        onPress={onRemove}
      />
    </Capped>
  );
}

/** The default of the `composer.attachments` slot: a chip with a thumbnail for each image of the next prompt. */
export function AttachmentTray({
  client,
  intake,
}: {
  readonly client: ClientStore;
  readonly intake: ImageIntake;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const sessionId = useStore(client, (state) => state.activeSessionId) ?? "";
  const images = useStore(intake.drafts, (drafts) => drafts[sessionId]) ?? NONE;
  if (images.length === 0) return null;
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-row flex-wrap ${gap}`}>
      {images.map((image) => (
        <Chip key={image.id} image={image} onRemove={() => intake.remove(sessionId, image.id)} />
      ))}
    </div>
  );
}
