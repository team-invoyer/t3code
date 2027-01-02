import { useAtomValue } from "@effect/atom-react";
import {
  rowCopy,
  ticketLine,
  type TicketStatus,
} from "@t3tools/client-runtime/harness/status-list";
import { answerNote, isLiveBroken } from "@t3tools/client-runtime/harness/step-copy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ListSection } from "../../components/ui/ListSection";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { computersAtom, connectionAtom } from "../../state/harness";
import {
  lastSeenAtom,
  setStatusFolded,
  statusFoldedAtom,
  ticketStatusesAtom,
} from "../../state/harnessStatus";
import { ALL_TICKETS } from "../../state/statusFolds";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { StatusHead } from "./StatusHead";
import { StatusRows } from "./StatusRows";
import { TONE_TEXT } from "./testTones";
import { missingIn, useHeldConnection } from "./useHeldConnection";

/** A ticket with sub-sessions, while there is still something to see: merged alone is not. */
const isShown = ({ code, rows, own }: TicketStatus) =>
  code !== null &&
  rows.length > 0 &&
  ((own !== null && own.state !== "done") || rows.some(({ state }) => state !== "merged"));

/** Which computers' chats may be missing, and every ticket's sub-sessions, before the chats themselves. */
export function TicketsStatus({
  environmentId,
  onOpenThread,
  className,
}: {
  /** The computer the owner filters by. */
  readonly environmentId: EnvironmentId | null;
  /** The way the chats below open: beside the list where there is room. */
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
  readonly className?: string;
}) {
  const m = useMessages();
  const folded = useAtomValue(statusFoldedAtom(ALL_TICKETS)) === true;
  const missing = missingIn(useHeldConnection(useAtomValue(connectionAtom)), environmentId);
  const lists = useAtomValue(ticketStatusesAtom).filter(
    (list) =>
      isShown(list) && (environmentId === null || list.chat.environmentId === environmentId),
  );
  if (lists.length === 0 && missing.length === 0) return null;
  return (
    <View className={cn("gap-3 pb-4", className)}>
      {missing.length === 0 ? null : (
        <AppText className="text-sm text-foreground-secondary">
          {answerNote("told", 0, missing, m)}
        </AppText>
      )}
      {lists.length === 0 ? null : (
        <StatusHead
          rows={lists.flatMap(({ rows }) => rows)}
          folded={folded}
          onToggle={() => setStatusFolded(ALL_TICKETS, !folded)}
        />
      )}
      {folded
        ? null
        : lists.map((list) => <Ticket key={list.key} list={list} onOpenThread={onOpenThread} />)}
    </View>
  );
}

function Ticket({
  list,
  onOpenThread,
}: {
  readonly list: TicketStatus;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatTime = useMessageTimeFormatter();
  const computers = useAtomValue(computersAtom);
  const lastSeen = useAtomValue(lastSeenAtom(list.chat.environmentId));
  const computer =
    computers.length < 2
      ? undefined
      : computers.find(({ environmentId }) => environmentId === list.chat.environmentId);
  const line = ticketLine(
    list,
    {
      computer: computer?.name ?? null,
      lastSeen: lastSeen === null ? null : formatTime(lastSeen),
    },
    m,
  );
  const { own } = list;
  const asks =
    own?.state === "needsYou" ? gt`Needs you: ${{ step: rowCopy(own, 0, m).now }}` : null;
  const broken = own !== null && typeof own.now !== "string" && isLiveBroken(own.now);
  return (
    <View className={cn(list.lost && "opacity-60")}>
      <ListSection>
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={[list.code, list.title, asks, line].filter(Boolean).join(", ")}
          onPress={() => onOpenThread(list.chat)}
          className="min-h-11 flex-row items-center gap-3 px-3.5 py-3"
        >
          <View className="min-w-0 flex-1 gap-0.5">
            <AppText className="font-mono text-xs text-primary-text">{list.code}</AppText>
            {list.title === "" ? null : (
              <AppText className="text-base font-t3-bold text-foreground">{list.title}</AppText>
            )}
            {asks === null ? null : (
              <AppText
                className={cn("text-sm font-t3-medium", TONE_TEXT[broken ? "bad" : "warning"])}
              >
                {asks}
              </AppText>
            )}
            {line === "" ? null : (
              <AppText className="text-sm text-foreground-secondary">{line}</AppText>
            )}
          </View>
          <SymbolView
            name="chevron.right"
            size={16}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        </RowPressable>
        <View className="bg-border-subtle" style={{ height: StyleSheet.hairlineWidth }} />
        <StatusRows
          rows={list.rows}
          // The owner answers in the ticket's chat.
          onPress={(row) => onOpenThread(row.state === "needsYou" ? list.chat : row.threadRef)}
        />
      </ListSection>
    </View>
  );
}
