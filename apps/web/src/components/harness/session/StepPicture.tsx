import { turnItemOutputImages } from "@t3tools/client-runtime/work-log/item-detail";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { ChatMarkdownAssetImage } from "~/components/chat/ChatMarkdownMedia";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "~/components/chat/ExpandedImagePreview";
import { cn } from "~/lib/utils";
import { type TurnItemDetailSource, useTurnItemDetail } from "~/state/queries";

import type { TestingStep } from "./testingRun";

/**
 * The page as Claude last saw it before asking a testing step. The picture lies behind its
 * siblings in the whole tab; a text in its place takes the room they leave.
 */
export function StepPicture({
  environmentId,
  threadId,
  step,
  source,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly step: TestingStep;
  readonly source?: TurnItemDetailSource | undefined;
}) {
  const gt = useGT();
  const [large, setLarge] = useState<ExpandedImagePreview | null>(null);
  const { picture } = step;
  const detail = useTurnItemDetail(
    picture === undefined
      ? null
      : { environmentId, threadId, itemId: picture.itemId, revision: picture.requestId },
    source,
  );
  const item = detail.data?.item;
  const image = item ? turnItemOutputImages(item).at(-1) : undefined;
  return (
    <section
      aria-label={gt`Step ${{ n: step.n }} · last picture before the question`}
      className={cn(
        "flex min-w-0 grow items-start text-xs text-label-secondary",
        image !== undefined && [
          "absolute inset-0 overflow-y-auto",
          // Lifts Chat's size cap and frame; a style prop would drop the picture's known shape.
          "*:max-h-none! *:w-full! *:max-w-full! *:rounded-none! *:border-0!",
          // Chat's own text for a picture it can't draw.
          "has-[>[role=alert]]:static has-[>[role=alert]]:overflow-visible",
          "*:[[role=alert]]:my-auto *:[[role=alert]]:aspect-auto! *:[[role=alert]]:bg-transparent",
        ],
      )}
    >
      {image !== undefined ? (
        <ChatMarkdownAssetImage
          environmentId={environmentId}
          resource={image}
          alt={gt`Step ${{ n: step.n }}: the page as Claude saw it`}
          showTooltip={false}
          onImageExpand={setLarge}
        />
      ) : (
        <p className="my-auto w-full text-center">
          {picture === undefined ? (
            <T>No picture was taken for this step.</T>
          ) : detail.data === null && detail.error === null ? (
            <T>Loading the picture…</T>
          ) : (
            <T>The picture can't be loaded.</T>
          )}
        </p>
      )}
      {large === null ? null : (
        <ExpandedImageDialog preview={large} onClose={() => setLarge(null)} />
      )}
    </section>
  );
}
