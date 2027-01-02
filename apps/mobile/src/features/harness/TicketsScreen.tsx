import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  groupBySeverity,
  isoDateToLocal,
  localIsoDate,
  type SeverityGroup,
  shiftIsoDate,
  ticketTotals,
} from "@t3tools/client-runtime/harness/ticket-groups";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { IconButton } from "../../components/ui/IconButton";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import {
  computersAtom,
  harnessQueries,
  newEnvironmentsAtom,
  ticketsDayAtom,
  ticketStepsAtom,
} from "../../state/harness";
import { formatEnvironmentQueryError } from "../../state/query";
import { usePullToRefresh } from "../../state/use-pull-to-refresh";
import { useConnectionsReady } from "../../state/workspace";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { NewComputers } from "./NewComputers";
import { TicketRow } from "./TicketRow";

/** Invoyer's plan for a day. */
export function TicketsScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const formatTime = useMessageTimeFormatter();
  const today = localIsoDate(useNowMinuteMs());
  // Null follows the clock, so an app left open overnight shows the new day.
  const [picked, setPicked] = useState<string | null>(null);
  const date = picked ?? today;
  const step = (days: number) => {
    const next = shiftIsoDate(date, days);
    setPicked(next === today ? null : next);
  };
  const computers = useAtomValue(computersAtom);
  const computersReady = useConnectionsReady();
  const hasNew = useAtomValue(newEnvironmentsAtom).length > 0;
  const day = useAtomValue(ticketsDayAtom(date));
  const pull = usePullToRefresh(
    day.computer === null
      ? null
      : harnessQueries.ticketsToday({
          environmentId: day.computer.environmentId,
          input: { date },
        }),
  );

  const body = () => {
    if (computers.length === 0) {
      return computersReady && !hasNew ? (
        <EmptyState
          variant="plain"
          title={gt`No computer yet`}
          detail={gt`Add a computer in Settings first.`}
        />
      ) : null;
    }
    return (
      <>
        {day.offline ? (
          <Notice
            tone="warning"
            message={[
              day.syncedAt === null
                ? null
                : gt`Offline · last synced ${{ time: formatTime(new Date(day.syncedAt).toISOString()) }}`,
              day.failure !== null
                ? formatEnvironmentQueryError(day.failure, m)
                : day.syncedAt === null
                  ? gt`No computer is connected.`
                  : null,
            ]
              .filter(Boolean)
              .join("\n")}
          />
        ) : null}
        {day.tickets === null ? (
          day.offline ? null : (
            <View className="items-center py-10">
              <AppActivityIndicator accessibilityLabel={gt`Reading the tickets…`} />
            </View>
          )
        ) : day.tickets.length === 0 ? (
          <EmptyState variant="plain" title={gt`Nothing planned`} />
        ) : (
          groupBySeverity(day.tickets).map((group) => (
            <Group
              key={group.label ?? ""}
              group={group}
              environmentId={day.computer!.environmentId}
            />
          ))
        )}
      </>
    );
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar embedded title={gt({ context: "screen title, list of tickets" })`Tickets`} />
      <ScreenContent surface="screen">
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5 pt-2"
          contentContainerStyle={{ paddingBottom: insets.bottom + 96 }}
          refreshControl={
            <RefreshControl refreshing={pull.refreshing} onRefresh={() => void pull.onRefresh()} />
          }
        >
          <NewComputers />
          <DayPager
            date={date}
            onStep={step}
            onToday={picked === null ? null : () => setPicked(null)}
          />
          {day.tickets === null || day.tickets.length === 0 ? null : (
            <Totals
              {...ticketTotals(day.tickets)}
              reader={computers.length > 1 ? (day.computer?.name ?? null) : null}
            />
          )}
          {body()}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}

function DayPager(props: {
  readonly date: string;
  readonly onStep: (days: number) => void;
  /** Null on today. */
  readonly onToday: (() => void) | null;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const label = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(isoDateToLocal(props.date));
  return (
    <View className="flex-row items-center gap-1">
      <IconButton
        icon="chevron.left"
        accessibilityLabel={gt`Previous day`}
        onPress={() => props.onStep(-1)}
      />
      <AppText
        accessibilityLiveRegion="polite"
        className="min-w-28 text-center text-base font-t3-medium"
      >
        {label}
      </AppText>
      <IconButton
        icon="chevron.right"
        accessibilityLabel={gt`Next day`}
        onPress={() => props.onStep(1)}
      />
      <View className="flex-1" />
      {props.onToday === null ? null : (
        <View>
          <Button
            size="compact"
            tone="text"
            label={gt({ context: "verb, shows today's tickets" })`Today`}
            onPress={props.onToday}
          />
        </View>
      )}
    </View>
  );
}

function Totals({
  open,
  done,
  failed,
  reader,
}: ReturnType<typeof ticketTotals> & {
  /** The computer that read the list; null while there is only one. */
  readonly reader: string | null;
}) {
  const gt = useGT();
  // Open ones alone are counted by their groups.
  const counted = done > 0 || failed > 0;
  if (!counted && reader === null) return null;
  return (
    <AppText className="px-2 text-sm text-foreground-secondary">
      {[
        counted && open > 0 ? gt`${{ open }} open` : null,
        done > 0 ? gt`${{ done }} done` : null,
        failed > 0 ? gt`${{ failed }} failed` : null,
        reader === null ? null : gt`Read by ${{ computer: reader }}`,
      ]
        .filter(Boolean)
        .join(" · ")}
    </AppText>
  );
}

const FOLDED_SEVERITY = /^sev\s*e$/i;

function Group(props: { readonly group: SeverityGroup; readonly environmentId: string }) {
  const gt = useGT();
  const navigation = useNavigation();
  const steps = useAtomValue(ticketStepsAtom);
  const { label, tickets } = props.group;
  const [open, setOpen] = useState(label === null || !FOLDED_SEVERITY.test(label));
  return (
    <ListSection
      title={`${label ?? gt`No severity`} · ${tickets.length}`}
      trailing={
        <Button
          size="compact"
          tone="text"
          label={
            open
              ? gt({ context: "verb, folds a group of tickets" })`Hide`
              : gt({ context: "verb, unfolds a group of tickets" })`Show`
          }
          onPress={() => setOpen(!open)}
        />
      }
      separated
    >
      {open
        ? tickets.map((ticket) => (
            <TicketRow
              key={ticket.code}
              ticket={ticket}
              chat={steps.get(ticket.code) ?? null}
              onPress={() =>
                navigation.navigate("HarnessTicket", {
                  environmentId: props.environmentId,
                  code: ticket.code,
                })
              }
            />
          ))
        : null}
    </ListSection>
  );
}
