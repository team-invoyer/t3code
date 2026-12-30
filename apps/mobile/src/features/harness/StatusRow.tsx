import {
  rowCopy,
  type StatusRow as Row,
  type StatusState,
} from "@t3tools/client-runtime/harness/status-list";
import { isLiveBroken } from "@t3tools/client-runtime/harness/step-copy";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { TONE_TEXT } from "./testTones";

const DOT: Record<StatusState, string> = {
  needsYou: "bg-warning-foreground",
  failed: "bg-danger-foreground",
  parked: "bg-warning-foreground",
  stopped: "bg-warning-foreground",
  working: "bg-primary",
  lost: "bg-foreground-muted",
  done: "bg-adaptive-emerald-600-400",
  merged: "bg-foreground-muted",
};
const WORD: Partial<Record<StatusState, string>> = {
  needsYou: cn("font-t3-bold", TONE_TEXT.warning),
  failed: cn("font-t3-medium", TONE_TEXT.bad),
  done: cn("font-t3-medium", TONE_TEXT.good),
};

/** One sub-session: what it does or asks, and how far it is. */
export function StatusRow({
  row,
  hidesReason,
  onPress,
}: {
  readonly row: Row;
  readonly hidesReason: boolean;
  readonly onPress: () => void;
}) {
  const m = useMessages();
  const copy = rowCopy(row, useNowMinuteMs(), m);
  const looks = typeof row.now !== "string" && isLiveBroken(row.now) ? "failed" : row.state;
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={copy.spoken}
      onPress={onPress}
      className="min-h-11 flex-row items-center gap-2.5 px-3.5 py-2.5"
    >
      <View className={cn("size-2 shrink-0 rounded-full", DOT[looks])} />
      <View className="min-w-0 flex-1">
        <AppText className="text-base font-t3-medium text-foreground">{copy.name}</AppText>
        {copy.now === "" || hidesReason ? null : (
          <AppText className="text-sm text-foreground-secondary">{copy.now}</AppText>
        )}
      </View>
      <AppText className={cn("max-w-[40%] text-right text-sm", WORD[looks] ?? TONE_TEXT.plain)}>
        {
          // A phone has room for one of them, and the count says more than the minutes.
          row.state === "working" && copy.tasks !== "" ? copy.tasks : copy.state
        }
      </AppText>
    </RowPressable>
  );
}
