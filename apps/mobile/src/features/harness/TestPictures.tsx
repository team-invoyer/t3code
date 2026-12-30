import { assetImageCacheKey } from "@t3tools/client-runtime/state/asset-image-cache-key";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTest, HarnessTestPicture } from "@t3tools/contracts/harnessTests";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useId, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { FilePreviewModal, type FilePreviewItem } from "../../components/ui/FilePreviewModal";
import { PresentationSource } from "../../components/ui/NativePresentation";
import { cn } from "../../lib/cn";
import { useImageAssetUrlState } from "../../state/assets";

const WIDTH = 164;
const HEIGHT = 188;

interface Shown {
  readonly environmentId: EnvironmentId;
  readonly test: Pick<HarnessTest, "ticket" | "run" | "revision">;
}

const resourceOf = ({ ticket, run }: Shown["test"], file: string) => ({
  _tag: "harness-test-picture" as const,
  ticket,
  run,
  file,
});

/** The pictures of a test, side by side to swipe. A tap opens them large, to swipe there too. */
export function TestPictures({
  pictures,
  ...shown
}: Shown & { readonly pictures: ReadonlyArray<HarnessTestPicture> }) {
  const id = useId();
  const [open, setOpen] = useState<number | null>(null);
  const items = pictures.map((picture, place): FilePreviewItem => ({
    kind: "image",
    name: picture.caption,
    sourceIdentifier: `${id}:${place}`,
    environmentId: shown.environmentId,
    resource: resourceOf(shown.test, picture.file),
  }));
  const opened = open === null ? undefined : items[open];
  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="gap-2.5 px-4"
        className="grow-0"
      >
        {pictures.map((picture, place) => (
          <Picture
            key={picture.file}
            {...shown}
            picture={picture}
            sourceIdentifier={`${id}:${place}`}
            onOpen={() => setOpen(place)}
          />
        ))}
      </ScrollView>
      <FilePreviewModal
        source={opened === undefined ? null : { ...opened, gallery: items }}
        onRequestClose={() => setOpen(null)}
      />
    </>
  );
}

function Picture({
  environmentId,
  test,
  picture,
  sourceIdentifier,
  onOpen,
}: Shown & {
  readonly picture: HarnessTestPicture;
  readonly sourceIdentifier: string;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  // The same name can get another picture while the agent still tests.
  const resource = resourceOf(test, picture.file);
  const url = useImageAssetUrlState(environmentId, resource, test.revision);
  const uri = url._tag === "Success" ? url.url : null;
  const cacheKey =
    url._tag === "Success"
      ? assetImageCacheKey(environmentId, resource, url.fileRevision)
      : undefined;
  const [failed, setFailed] = useState<string | null>(null);
  const missing = url._tag === "Failure" || (uri !== null && uri === failed);
  return (
    <View className="gap-1.5" style={{ width: WIDTH }}>
      <PresentationSource identifier={sourceIdentifier}>
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel={picture.caption}
          accessibilityHint={gt`Opens the picture large`}
          disabled={missing}
          onPress={onOpen}
          className="items-center justify-center overflow-hidden rounded-[10px] border border-border bg-grouped-card active:opacity-70"
          style={{ width: WIDTH, height: HEIGHT }}
        >
          {missing ? (
            <AppText className="px-3 text-center text-xs text-foreground-muted">
              {gt`The picture can't be loaded.`}
            </AppText>
          ) : uri === null ? (
            <AppActivityIndicator />
          ) : (
            <Image
              source={{ uri, cacheKey }}
              contentFit="contain"
              cachePolicy="memory-disk"
              accessible={false}
              onError={() => setFailed(uri)}
              style={{ width: "100%", height: "100%" }}
            />
          )}
        </Pressable>
      </PresentationSource>
      <AppText
        // Read with the picture.
        accessibilityElementsHidden
        importantForAccessibility="no"
        className={cn(
          "text-xs",
          picture.side === "now" ? "font-t3-bold text-foreground" : "text-foreground-secondary",
        )}
      >
        {picture.caption}
      </AppText>
    </View>
  );
}
