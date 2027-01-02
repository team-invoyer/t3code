import { shownRows, type StatusRow as Row } from "@t3tools/client-runtime/harness/status-list";
import { useGT } from "gt-react-native";
import { Fragment, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { StatusRow } from "./StatusRow";

/** The first six rows, then what a tap shows: the others, and those that are merged. */
export function StatusRows({
  rows: all,
  cardsBelow = false,
  showsMerged = false,
  onPress,
}: {
  readonly rows: ReadonlyArray<Row>;
  /** The card of what a row asks stands right below, with its reason. */
  readonly cardsBelow?: boolean;
  /** Its heading counts them, so no line of its own does. */
  readonly showsMerged?: boolean;
  readonly onPress: (row: Row) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState({ all: false, merged: false });
  const { rows, more, merged } = shownRows(all, { ...open, merged: open.merged || showsMerged });
  const toggle = (label: string, expanded: boolean, change: Partial<typeof open>) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={() => setOpen({ ...open, ...change })}
      className="min-h-11 justify-center"
    >
      <AppText className="text-sm font-t3-medium text-primary-text">{label}</AppText>
    </Pressable>
  );
  return (
    <>
      {rows.map((row, index) => (
        <Fragment key={row.key}>
          {index === 0 ? null : (
            <View
              className="mx-3.5 bg-border-subtle"
              style={{ height: StyleSheet.hairlineWidth }}
            />
          )}
          <StatusRow
            row={row}
            hidesReason={cardsBelow && row.card !== null}
            onPress={() => onPress(row)}
          />
        </Fragment>
      ))}
      {more > 0 || (merged > 0 && !showsMerged) ? (
        <View className="flex-row flex-wrap gap-x-6 px-3.5">
          {more > 0
            ? toggle(open.all ? gt`Show fewer` : gt`Show ${{ count: more }} more`, open.all, {
                all: !open.all,
              })
            : null}
          {merged > 0 && !showsMerged
            ? toggle(gt`${{ count: merged }} merged`, open.merged, { merged: !open.merged })
            : null}
        </View>
      ) : null}
    </>
  );
}
