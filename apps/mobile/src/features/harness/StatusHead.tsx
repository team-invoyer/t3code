import { statesCopy, type StatusRow } from "@t3tools/client-runtime/harness/status-list";
import { useMessages } from "gt-react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { TONE_TEXT } from "./testTones";

/** "4 sub-sessions 1 needs you, 2 working, 1 done". A tap folds what is below, or shows it. */
export function StatusHead({
  rows,
  folded,
  brief = false,
  onToggle,
  className,
}: {
  readonly rows: ReadonlyArray<StatusRow>;
  /** Shows only what needs the owner: with very large text the counts would fill the screen. */
  readonly brief?: boolean;
  readonly folded: boolean;
  readonly onToggle: () => void;
  readonly className?: string;
}) {
  const m = useMessages();
  const { total, needsYou, others } = statesCopy(rows, m);
  const counts = [needsYou, ...others].filter((text) => text !== null);
  const shown = brief ? [] : others;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={[total, ...counts].join(", ")}
      onPress={onToggle}
      className={cn("min-h-11 flex-row items-center gap-2 py-2.5", className)}
    >
      <AppText className="min-w-0 flex-1 text-sm text-foreground-secondary">
        <AppText className="text-sm font-t3-bold text-foreground">{total}</AppText>
        {"  "}
        {needsYou === null ? null : (
          <AppText className={cn("text-sm font-t3-bold", TONE_TEXT.warning)}>{needsYou}</AppText>
        )}
        {needsYou !== null && shown.length > 0 ? ", " : null}
        {shown.join(", ")}
      </AppText>
      <SymbolView
        name={folded ? "chevron.down" : "chevron.up"}
        size={14}
        tintColorClassName="accent-chevron"
        type="monochrome"
        weight="semibold"
      />
    </Pressable>
  );
}
