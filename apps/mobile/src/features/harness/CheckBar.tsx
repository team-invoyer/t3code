import type { HarnessTestCheckState } from "@t3tools/contracts/harnessTests";
import { View } from "react-native";

import { cn } from "../../lib/cn";

const BLOCK_CLASS: Record<HarnessTestCheckState, string> = {
  passed: "bg-adaptive-emerald-600-400",
  testing: "bg-primary",
  fixing: "bg-warning-foreground",
  waiting: "bg-subtle-strong",
};

/** One block per check. The words beside it say the same, so it is not read out. */
export function CheckBar({ bar }: { readonly bar: ReadonlyArray<HarnessTestCheckState> }) {
  // Many checks need the room of the gaps.
  const gap = bar.length > 60 ? 0 : bar.length > 24 ? 1 : 4;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="flex-row"
      style={{ gap }}
    >
      {bar
        .map((state, place) => ({ state, place }))
        .map(({ state, place }) => (
          <View
            key={place}
            className={cn("h-1.5 min-w-0 flex-1 rounded-[2px]", BLOCK_CLASS[state])}
          />
        ))}
    </View>
  );
}
