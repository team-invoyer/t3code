import type { HarnessTestLiveStep } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { WholeText } from "./WholeText";

const TEXT = "font-mono text-xs text-foreground";

/** The command a live step stopped at, whole, and what had run on the live server before it. */
export function StoppedCommands({
  command,
  ran,
}: Pick<NonNullable<HarnessTestLiveStep["stoppedAt"]>, "ran"> & {
  /** Null where the question about it shows it. */
  readonly command: string | null;
}) {
  const gt = useGT();
  return (
    <View className="gap-1.5">
      {command === null ? null : (
        <View className="rounded-xl border border-danger-foreground bg-card px-3 py-2">
          <WholeText text={command} className={TEXT} />
        </View>
      )}
      {ran.length === 0 ? null : (
        <>
          <AppText className="px-1 text-xs text-foreground-secondary">{gt`Ran before it`}</AppText>
          <View className="rounded-xl border border-border bg-card">
            {ran.map((one, place) => (
              <View
                // oxlint-disable-next-line react/no-array-index-key -- two commands may read alike
                key={place}
                className={cn("px-3 py-2", place > 0 && "border-t border-border")}
              >
                <WholeText text={one} className={TEXT} />
              </View>
            ))}
          </View>
        </>
      )}
    </View>
  );
}
