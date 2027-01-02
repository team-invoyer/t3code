import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { computersAtom, testsAtom } from "../../state/harness";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { TestRow } from "./TestRow";
import { useTestsList } from "./useTestsList";

/** Each ticket's newest test, over all computers. */
export function TestsScreen() {
  const gt = useGT();
  const goBack = useWorkspaceBackNavigation();
  const insets = useSafeAreaInsets();
  const { bands, heading, isBandNamed, known } = useTestsList();
  const { read } = useAtomValue(testsAtom);
  const computers = useAtomValue(computersAtom);
  const away = computers.filter(({ connected }) => !connected).map(({ name }) => name);
  const reading = computers.some(
    ({ connected, environmentId }) => connected && !read.has(environmentId),
  );
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Testing runs`} onBack={goBack} />
      <ScreenContent surface="screen">
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        >
          {away.length === 0 ? null : (
            <Notice tone="warning" message={gt`Not connected: ${{ computers: away.join(", ") }}`} />
          )}
          {bands.length > 0 ? (
            <>
              <AppText accessibilityRole="header" className="text-lg font-t3-bold">
                {heading}
              </AppText>
              {bands.map(({ group, note, rows, title }) => (
                <ListSection
                  key={group}
                  title={isBandNamed ? "" : [title, note].filter(Boolean).join(" · ")}
                  separated
                >
                  {rows.map(({ at, card }) => (
                    <TestRow
                      key={`${at.environmentId} ${at.test.ticket}`}
                      at={at}
                      card={card}
                      heading={title}
                    />
                  ))}
                </ListSection>
              ))}
            </>
          ) : reading ? (
            <View className="items-center py-16">
              <AppActivityIndicator accessibilityLabel={gt`Reading the tests…`} />
            </View>
          ) : known ? (
            <EmptyState variant="plain" title={gt`No tests yet`} />
          ) : (
            <EmptyState variant="plain" title={heading} />
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}
