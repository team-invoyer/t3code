import { useAtomValue } from "@effect/atom-react";
import { liveCheckPictures, type TestCard } from "@t3tools/client-runtime/harness/test-card";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { connectedAtom, harnessQueries } from "../../state/harness";
import { useEnvironmentQuery } from "../../state/query";
import { TestPictures } from "./TestPictures";

/** The pictures of the live check. They stay on the computer that made them. */
export function LivePictures({
  at: { elsewhere, environmentId, run, ticket, title },
}: {
  readonly at: NonNullable<TestCard["livePictures"]>;
}) {
  const reached = useAtomValue(connectedAtom(environmentId));
  const check = useEnvironmentQuery(
    reached ? harnessQueries.test({ environmentId, input: { ticket, run } }) : null,
  );
  const pictures = check.data === null ? [] : liveCheckPictures(check.data);
  return (
    <View className="gap-2 pt-2">
      <AppText accessibilityRole="header" className="px-4 text-base font-t3-bold text-foreground">
        {title}
      </AppText>
      {check.data !== null && pictures.length > 0 ? (
        <TestPictures environmentId={environmentId} test={check.data} pictures={pictures} />
      ) : check.isPending && check.error === null ? null : (
        <AppText className="px-4 text-sm text-foreground-secondary">{elsewhere}</AppText>
      )}
    </View>
  );
}
