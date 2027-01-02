import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTest, HarnessTestPicture } from "@t3tools/contracts/harnessTests";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { useAssetUrlState, useShownImageAssetUrlState } from "~/assets/assetUrls";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "~/components/chat/ExpandedImagePreview";
import { cn } from "~/lib/utils";

export type TestRun = Pick<HarnessTest, "ticket" | "run">;

/** `page`: the whole tab. `chat`: over the message box, where there is little height. */
export type TestPlace = "page" | "chat";

/** One picture in its frame, whole and never cut; a click opens it large. */
export function TestPicture({
  environmentId,
  test: { ticket, run },
  file,
  caption,
  className,
  onShown,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: TestRun;
  readonly file: string;
  readonly caption: string;
  readonly className?: string;
  readonly onShown?: (url: string) => void;
  readonly onOpen: (url: string) => void;
}) {
  const gt = useGT();
  const resource = { _tag: "harness-test-picture", ticket, run, file } as const;
  const url = useShownImageAssetUrlState(
    environmentId,
    resource,
    useAssetUrlState(environmentId, resource),
  );
  const [broken, setBroken] = useState<string | null>(null);
  const src = url._tag === "Success" ? url.url : null;
  const failed = url._tag === "Failure" || (src !== null && broken === src);
  return (
    <button
      type="button"
      aria-label={gt`Open large: ${{ caption }}`}
      disabled={src === null || failed}
      className={cn(
        "flex w-full cursor-zoom-in items-center justify-center overflow-clip rounded-harness-card border border-border bg-muted text-xs text-label-secondary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default",
        className,
      )}
      data-harness-test-picture={file}
      onClick={() => src !== null && onOpen(src)}
    >
      {failed ? (
        <T>The picture can't be loaded.</T>
      ) : src === null ? null : (
        <img
          src={src}
          alt=""
          className="size-full object-contain"
          onLoad={() => onShown?.(src)}
          onError={() => setBroken(src)}
        />
      )}
    </button>
  );
}

/** Pictures of one thing before and now side by side, then the others. */
function groupPictures(pictures: ReadonlyArray<HarnessTestPicture>): {
  readonly pairs: ReadonlyArray<readonly [HarnessTestPicture, HarnessTestPicture]>;
  readonly others: ReadonlyArray<HarnessTestPicture>;
} {
  const pairs = pictures.flatMap((before) => {
    const now = pictures.find(({ pair, side }) => side === "now" && pair === before.pair);
    return before.side === "before" && before.pair !== null && now !== undefined
      ? [[before, now] as const]
      : [];
  });
  const paired = new Set(pairs.flat());
  return { pairs, others: pictures.filter((picture) => !paired.has(picture)) };
}

/**
 * Before and now side by side, the others below. In one column all stand in one row, which moves
 * sideways and gives its height to what the owner reads.
 */
export function TestPictures({
  environmentId,
  test,
  pictures,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: TestRun;
  readonly pictures: ReadonlyArray<HarnessTestPicture>;
}) {
  const [large, setLarge] = useState<ExpandedImagePreview | null>(null);
  // Only what is on screen can be leafed through large.
  const urls = useRef(new Map<string, string>());
  const { pairs, others } = groupPictures(pictures);
  // Two or fewer pictures without a pair have the room of one.
  const shape = (paired: boolean) =>
    paired || others.length === 2
      ? { span: "col-span-3", height: "h-80" }
      : others.length === 1
        ? { span: "col-span-6", height: "h-80" }
        : { span: "col-span-2", height: "h-44" };
  const figure = (picture: HarnessTestPicture, paired: boolean) => {
    const { span, height } = shape(paired);
    return (
      <figure
        key={picture.file}
        className={cn(
          "flex min-w-0 flex-col gap-1.5 @max-[56rem]/test:w-44 @max-[56rem]/test:max-w-80 @max-[56rem]/test:shrink-0 @max-[56rem]/test:grow @max-[56rem]/test:gap-1",
          span,
        )}
      >
        <TestPicture
          environmentId={environmentId}
          test={test}
          file={picture.file}
          caption={picture.caption}
          className={cn(
            height,
            "@max-[56rem]/test:h-auto @max-[56rem]/test:min-h-0 @max-[56rem]/test:grow @max-[56rem]/test:basis-0",
          )}
          onShown={(url) => urls.current.set(picture.file, url)}
          onOpen={(url) => {
            urls.current.set(picture.file, url);
            const images = pictures.flatMap(({ caption, file }) => {
              const src = urls.current.get(file);
              return src === undefined ? [] : [{ src, name: caption, file }];
            });
            setLarge({ images, index: images.findIndex(({ file }) => file === picture.file) });
          }}
        />
        <figcaption
          className={cn(
            "text-xs @max-[56rem]/test:truncate",
            picture.side === "now" ? "font-medium text-label-primary" : "text-label-secondary",
          )}
        >
          {picture.caption}
        </figcaption>
      </figure>
    );
  };
  return (
    <>
      <div className="grid grid-cols-6 gap-x-4 gap-y-4.5 @max-[56rem]/test:order-1 @max-[56rem]/test:flex @max-[56rem]/test:min-h-22 @max-[56rem]/test:shrink @max-[56rem]/test:basis-44 @max-[56rem]/test:gap-2.5 @max-[56rem]/test:overflow-x-auto">
        {pairs.flat().map((picture) => figure(picture, true))}
        {others.map((picture) => figure(picture, false))}
      </div>
      {large === null ? null : (
        <ExpandedImageDialog preview={large} onClose={() => setLarge(null)} />
      )}
    </>
  );
}
