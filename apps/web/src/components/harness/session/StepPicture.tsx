import { turnItemOutputImages } from "@t3tools/client-runtime/work-log/item-detail";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { ChatMarkdownAssetImage } from "~/components/chat/ChatMarkdownMedia";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "~/components/chat/ExpandedImagePreview";
import { type TurnItemDetailSource, useTurnItemDetail } from "~/state/queries";

import type { TestingStep } from "./testingRun";

/** The page as Claude last saw it before asking a testing step. */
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
  const title = gt`Step ${{ n: step.n }} · last picture before the question`;
  let shown: ReactNode;
  if (picture === undefined) shown = <T>No picture was taken for this step.</T>;
  else if (image !== undefined) {
    shown = (
      <ChatMarkdownAssetImage
        environmentId={environmentId}
        resource={image}
        alt={gt`Step ${{ n: step.n }}: the page as Claude saw it`}
        onImageExpand={setLarge}
      />
    );
  } else if (detail.data === null && detail.error === null) {
    shown = <T>Loading the picture…</T>;
  } else shown = <T>The picture can't be loaded.</T>;
  return (
    <section aria-label={title} className="flex min-w-0 grow basis-80 flex-col gap-2">
      <p className="text-2xs leading-3.5 text-label-secondary">{title}</p>
      {/* Lifts Chat's size cap from the picture and its frame; a style prop would drop the known shape. */}
      <div className="text-xs text-label-secondary *:max-h-none! *:w-full! *:max-w-full!">
        {shown}
      </div>
      {large === null ? null : (
        <ExpandedImageDialog preview={large} onClose={() => setLarge(null)} />
      )}
    </section>
  );
}
