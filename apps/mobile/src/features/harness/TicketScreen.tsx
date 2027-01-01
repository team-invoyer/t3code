import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { Computer } from "@t3tools/client-runtime/harness/computers";
import { askingUnits } from "@t3tools/client-runtime/harness/status-list";
import { isLiveBroken, stepCopy } from "@t3tools/client-runtime/harness/step-copy";
import { testRow } from "@t3tools/client-runtime/harness/test-card";
import { testOfTicket } from "@t3tools/client-runtime/harness/tests";
import { titleWithoutCode } from "@t3tools/client-runtime/harness/ticket-code";
import {
  handoffField,
  type ParkedQuestion,
  parkedQueue,
  stageParts,
  type StageSegment,
  unitNote,
  unitState,
} from "@t3tools/client-runtime/harness/ticket-detail";
import { isVerifiedLive } from "@t3tools/client-runtime/harness/ticket-groups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type HarnessNextStep, waitsElsewhere } from "@t3tools/contracts/harnessSessions";
import type { HarnessUnitRow } from "@t3tools/contracts/harnessUnits";
import {
  TICKET_STAGE_BLOCKED,
  type TicketComment,
  type TicketCommentsPage,
  type TicketDetail,
} from "@t3tools/contracts/tickets";
import { htmlTextBlocks } from "@t3tools/shared/htmlTextBlocks";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { use, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { useQuietThreadShell } from "../../state/entities";
import {
  chatStepsAtom,
  computersAtom,
  computerTicketStepsAtom,
  harnessQueries,
  lastTicketHomeAtom,
  testsAtom,
} from "../../state/harness";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadShells } from "../../state/threads";
import { usePullToRefresh } from "../../state/use-pull-to-refresh";
import { useConnectionsReady } from "../../state/workspace";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useLargeText } from "./CardText";
import { TestRow } from "./TestRow";
import { stageText } from "./TicketRow";
import { useParkedCount } from "./useParkedAnswers";
import { helperOf, useTicketPlace } from "./useTicketPlace";

/** One ticket, read from the computer its chat runs on. */
export function TicketScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: string;
  readonly code: string;
}>) {
  const gt = useGT();
  const goBack = useWorkspaceBackNavigation();
  const place = useTicketPlace(route.params, {
    computersAtom,
    computersReady: useConnectionsReady(),
    ticketHomeAtom: lastTicketHomeAtom,
  });
  const nothing = () => {
    switch (place.kind) {
      case "asking":
        return (
          <View className="items-center py-16">
            <AppActivityIndicator accessibilityLabel={gt`Reading the ticket…`} />
          </View>
        );
      case "notACode":
        return <EmptyState variant="plain" title={gt`No such ticket`} />;
      case "unknownComputer":
        return (
          <EmptyState
            variant="plain"
            title={gt`Computer not found`}
            detail={gt`Open the ticket from Tickets.`}
          />
        );
      case "found":
        return null;
    }
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={
          place.kind === "found" ? place.code : gt({ context: "screen title, one ticket" })`Ticket`
        }
        onBack={goBack}
      />
      <ScreenContent surface="screen">
        {place.kind === "found" ? (
          <TicketPage
            key={`${place.computer.environmentId} ${place.code}`}
            code={place.code}
            computer={place.computer}
            chat={place.chat}
          />
        ) : (
          <ScreenScrollView contentInsetAdjustmentBehavior="automatic">
            {nothing()}
          </ScreenScrollView>
        )}
      </ScreenContent>
    </View>
  );
}

function TicketPage(props: {
  readonly code: string;
  readonly computer: Computer;
  readonly chat: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const registry = use(RegistryContext);
  const { code, computer } = props;
  const { environmentId } = computer;
  const helper = helperOf(computer, useAtomValue(computersAtom));
  const ownTicket = useEnvironmentQuery(harnessQueries.ticket({ environmentId, input: { code } }));
  const reads = ownTicket.data === null && helper !== undefined ? helper : computer;
  const reader = reads.environmentId;
  const ticketAtom = harnessQueries.ticket({ environmentId: reader, input: { code } });
  const commentsAtom = harnessQueries.comments({ environmentId: reader, input: { code } });
  const unitsAtom = harnessQueries.units({ environmentId, input: { ticket: code } });
  const ticket = useEnvironmentQuery(ticketAtom);
  const comments = useEnvironmentQuery(commentsAtom);
  const units = useEnvironmentQuery(unitsAtom);
  const readable = computer.connected || reader !== environmentId;
  const chatTitle = titleWithoutCode(useQuietThreadShell(props.chat)?.title ?? "", code);
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const steps = useAtomValue(chatStepsAtom);
  const pull = usePullToRefresh(ticketAtom);
  const [tab, setTab] = useState<"ticket" | "comments" | "status">("ticket");
  const target = { environmentId: String(environmentId), code };

  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-5 px-5 pt-3"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      refreshControl={
        <RefreshControl
          refreshing={pull.refreshing}
          onRefresh={() =>
            void pull.onRefresh(async () => {
              registry.refresh(commentsAtom);
              registry.refresh(unitsAtom);
            })
          }
        />
      }
    >
      {computer.connected ? null : (
        <Notice
          tone="warning"
          message={[
            gt`${{ computer: computer.name }} is not connected.`,
            reader === environmentId || ticket.data === null
              ? null
              : gt`Read by ${{ computer: reads.name }}`,
          ]
            .filter(Boolean)
            .join("\n")}
        />
      )}
      {ticket.data === null ? (
        !readable ? (
          chatTitle === "" ? null : (
            <AppText selectable accessibilityRole="header" className="text-xl font-t3-bold">
              {chatTitle}
            </AppText>
          )
        ) : ticket.error === null ? (
          <View className="items-center py-16">
            <AppActivityIndicator accessibilityLabel={gt`Reading the ticket…`} />
          </View>
        ) : (
          <ErrorBanner message={ticket.error} />
        )
      ) : (
        <>
          <Head ticket={ticket.data} />
          <StageBar ticket={ticket.data} />
        </>
      )}
      <Session
        code={code}
        computer={computer}
        chat={props.chat}
        finished={ticket.data !== null && isVerifiedLive(ticket.data)}
      />
      <Tested environmentId={environmentId} code={code} />
      {ticket.data === null || (units.data === null && units.error === null) ? null : (
        <Parked
          environmentId={environmentId}
          code={code}
          questions={parkedQueue(units.data, ticket.data.handoff)}
        />
      )}
      {units.data !== null ? (
        <Units
          units={units.data.units}
          asking={askingUnits(units.data, environmentId, { shells, steps })}
        />
      ) : computer.connected && units.error !== null ? (
        <ErrorBanner message={units.error} />
      ) : null}
      {ticket.data === null ? null : (
        <>
          <SegmentedControl
            role="tab"
            options={[
              { value: "ticket", label: gt({ context: "rail tab" })`Ticket` },
              {
                value: "comments",
                label:
                  comments.data === null || comments.data.total === 0
                    ? gt`Comments`
                    : gt`Comments · ${{ count: comments.data.total }}`,
              },
              { value: "status", label: gt({ context: "rail tab" })`Status` },
            ]}
            selected={tab}
            onSelect={setTab}
          />
          {tab === "ticket" ? (
            <Description html={ticket.data.scope} />
          ) : tab === "comments" ? (
            <Comments
              page={comments.data}
              readable={readable}
              error={comments.error}
              target={target}
            />
          ) : (
            <Status ticket={ticket.data} />
          )}
        </>
      )}
    </ScreenScrollView>
  );
}

function Head({ ticket }: { readonly ticket: TicketDetail }) {
  const gt = useGT();
  const about = [
    ticket.project?.name,
    ticket.parentCode === null ? null : gt`Subtask of ${{ parent: ticket.parentCode }}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const next = ticket.handoff.nextAction;
  return (
    <View className="gap-1">
      {about === "" ? null : <AppText className="text-sm text-foreground-muted">{about}</AppText>}
      <AppText selectable accessibilityRole="header" className="text-xl font-t3-bold">
        {ticket.title}
      </AppText>
      {next === null ? null : (
        <AppText numberOfLines={4} className="text-sm text-foreground-secondary">
          {gt`Next: ${{ next }}`}
        </AppText>
      )}
    </View>
  );
}

const SEGMENT_CLASS: Record<StageSegment, string> = {
  done: "bg-primary/45",
  current: "bg-primary",
  blocked: "bg-danger-foreground",
  empty: "bg-subtle-strong",
};

function StageBar({ ticket }: { readonly ticket: TicketDetail }) {
  const gt = useGT();
  // Their names would break in the middle of a word; the stage below says where it is.
  const large = useLargeText();
  const blocked = ticket.stage === TICKET_STAGE_BLOCKED;
  const parts = stageParts(ticket.stage, null);
  const titles = [
    gt({ context: "part of a ticket's work" })`Brainstorm`,
    gt({ context: "part of a ticket's work" })`Coding`,
    gt({ context: "part of a ticket's work" })`Testing & shipping`,
  ];
  return (
    <View
      accessible
      accessibilityLabel={gt`Stage ${{ stage: stageText(ticket) }}`}
      className="gap-2"
    >
      <View className="flex-row gap-2">
        {parts.map((stage) => (
          <View
            key={stage.part}
            className="gap-1.5"
            style={{ flexGrow: stage.segments.length, flexBasis: 0 }}
          >
            <View className="flex-row gap-0.5">
              {stage.segments.map((segment) => (
                <View
                  key={segment.step}
                  className={cn("h-1.5 flex-1 rounded-full", SEGMENT_CLASS[segment.state])}
                />
              ))}
            </View>
            {large ? null : (
              <AppText
                className={cn(
                  "text-xs",
                  stage.state === "current"
                    ? "font-t3-medium text-foreground"
                    : "text-foreground-muted",
                )}
              >
                {titles[stage.part - 1]}
              </AppText>
            )}
          </View>
        ))}
      </View>
      <AppText
        className={cn("text-sm", blocked ? "text-danger-foreground" : "text-foreground-secondary")}
      >
        {[stageText(ticket), blocked ? ticket.blockedReason : null].filter(Boolean).join(" · ")}
      </AppText>
    </View>
  );
}

/** Opens the ticket's chat, or the one way to start it. */
function Session(props: {
  readonly code: string;
  readonly computer: Computer;
  readonly chat: ScopedThreadRef | null;
  /** Nothing is left to do in the ticket, so neither button is a main one. */
  readonly finished: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const openThread = useOpenThread();
  const step = useAtomValue(computerTicketStepsAtom(props.computer.environmentId)).get(props.code);
  const { chat } = props;
  const hasTest = useTicketTest(props.computer.environmentId, props.code) !== null;
  if (chat === null) {
    return (
      <Button
        fullWidth
        tone={props.finished ? "secondary" : "primary"}
        label={gt({ context: "verb, starts a session" })`Start`}
        onPress={() => navigation.navigate("HarnessNewSession", { code: props.code })}
      />
    );
  }
  return (
    <View className="gap-2">
      <Button
        fullWidth
        tone={props.finished || waitsElsewhere(step?.step) ? "secondary" : "primary"}
        label={gt`Open on ${{ computer: props.computer.name }}`}
        onPress={() =>
          openThread({
            environmentId: String(chat.environmentId),
            threadId: String(chat.threadId),
          })
        }
      />
      {step === undefined || (hasTest && isAboutTest(step.step)) ? null : (
        <AppText
          className={cn(
            "text-center text-sm",
            isLiveBroken(step.step) ? "text-danger-foreground" : "text-foreground-secondary",
          )}
        >
          {stepCopy(step.step, m).title}
        </AppText>
      )}
    </View>
  );
}

const useTicketTest = (environmentId: EnvironmentId, code: string) =>
  useAtomValue(testsAtom, ({ tests }) => testOfTicket(tests, environmentId, code));

/** The row of the ticket's test says the same. */
const isAboutTest = (step: HarnessNextStep): boolean =>
  isLiveBroken(step) ||
  (step.kind === "request" && (step.signoff === "test-ok" || step.signoff === "go-live"));

/** The ticket's newest test; nothing before the first one. */
function Tested(props: { readonly environmentId: EnvironmentId; readonly code: string }) {
  const m = useMessages();
  const at = useTicketTest(props.environmentId, props.code);
  return at === null ? null : (
    <ListSection>
      <TestRow at={at} card={testRow(at.test, m)} onTicket />
    </ListSection>
  );
}

function Parked(props: {
  readonly environmentId: EnvironmentId;
  readonly code: string;
  readonly questions: ReadonlyArray<ParkedQuestion>;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, code } = props;
  const count = useParkedCount(props, props.questions);
  if (count === 0) return null;
  return (
    <ListSection>
      <ListRow
        icon="questionmark.circle.fill"
        label={gt`${plural(
          { count },
          {
            one: part`${{ count }} parked question`,
            other: part`${{ count }} parked questions`,
          },
        )}`}
        onPress={() =>
          navigation.navigate("HarnessParked", { environmentId: String(environmentId), code })
        }
      />
    </ListSection>
  );
}

function Units({
  units,
  asking,
}: {
  readonly units: ReadonlyArray<HarnessUnitRow>;
  /** What a unit's own chat asks the owner, by unit id. */
  readonly asking: ReadonlyMap<string, HarnessNextStep>;
}) {
  const gt = useGT();
  const m = useMessages();
  const state = (unit: HarnessUnitRow) => {
    if (asking.has(unit.id)) return gt`Needs you`;
    switch (unitState(unit)) {
      case "merged":
        return gt`Merged`;
      case "working":
        return gt({ context: "unit state" })`Coding`;
      case "stopped":
        return gt({ context: "state of a session" })`Stopped`;
      case "done":
        return gt({ context: "unit state" })`Done`;
      case "parked":
        return unit.parked.length > 0
          ? gt`Parked · ${{ count: unit.parked.length }}`
          : gt({ context: "unit state" })`Parked`;
    }
  };
  if (units.length === 0) return null;
  return (
    <ListSection title={gt`Units`} separated>
      {units.map((unit) => {
        const ask = asking.get(unit.id);
        const detail = [
          unit.repository,
          ask === undefined ? unitNote(unit) : stepCopy(ask, m).title,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <View key={unit.id} accessible className="gap-0.5 px-4 py-3">
            <View className="flex-row items-baseline gap-3">
              <AppText className="min-w-0 flex-1 text-base text-foreground">{unit.title}</AppText>
              <AppText
                className={cn(
                  "text-xs font-t3-medium",
                  unitState(unit) === "parked" || ask !== undefined
                    ? "text-warning-foreground"
                    : "text-foreground-muted",
                )}
              >
                {state(unit)}
              </AppText>
            </View>
            {detail === "" ? null : (
              <AppText className="text-xs text-foreground-muted">{detail}</AppText>
            )}
          </View>
        );
      })}
    </ListSection>
  );
}

const SHORT_DESCRIPTION = 6;

function Description({ html }: { readonly html: string | null }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  // The same line can stand in it twice, so its place is its key.
  const blocks = htmlTextBlocks(html ?? "").map((block, place) => ({
    ...block,
    text: block.text,
    place,
  }));
  const shown = open ? blocks : blocks.slice(0, SHORT_DESCRIPTION);
  if (blocks.length === 0) {
    return <AppText className="px-2 text-sm text-foreground-muted">{gt`No description.`}</AppText>;
  }
  return (
    <View className="gap-2 px-2">
      {shown.map((block) => (
        <View key={block.place} className="flex-row gap-2">
          {block.kind === "item" ? (
            <AppText className="text-sm text-foreground-muted">•</AppText>
          ) : null}
          <AppText
            selectable
            className={cn(
              "min-w-0 flex-1 text-sm text-foreground",
              block.kind === "heading" && "font-t3-bold",
            )}
          >
            {block.text}
          </AppText>
        </View>
      ))}
      {blocks.length > SHORT_DESCRIPTION ? (
        // The label starts where the text does.
        <View className="-ml-5">
          <Button
            size="compact"
            tone="text"
            label={open ? gt`Show less` : gt`Show all`}
            onPress={() => setOpen(!open)}
          />
        </View>
      ) : null}
    </View>
  );
}

/** A comment's text, one line per paragraph; its markup never reaches the screen. */
const commentText = (html: string) =>
  htmlTextBlocks(html)
    .map(({ kind, text }) => (kind === "item" ? `• ${text}` : text))
    .join("\n");

function Comments(props: {
  readonly page: TicketCommentsPage | null;
  /** The page says so itself when no computer can read them. */
  readonly readable: boolean;
  readonly error: string | null;
  readonly target: { readonly environmentId: string; readonly code: string };
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { page } = props;
  const comments = [...(page?.comments ?? [])].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  return (
    <View className="gap-4 px-2">
      {props.error === null || !props.readable ? null : <ErrorBanner message={props.error} />}
      {page === null && props.error === null && props.readable ? (
        <AppText className="text-sm text-foreground-muted">{gt`Loading comments…`}</AppText>
      ) : null}
      {page !== null && page.total > comments.length ? (
        <AppText className="text-sm text-foreground-muted">
          {gt`${{ shown: comments.length }} of ${{ total: page.total }} shown`}
        </AppText>
      ) : null}
      {comments.map((comment) => (
        <Comment key={comment.id} comment={comment} />
      ))}
      {page !== null && page.total === 0 ? (
        <AppText className="text-sm text-foreground-muted">{gt`No comments`}</AppText>
      ) : null}
      <Button
        fullWidth
        label={gt`Write to the client`}
        onPress={() => navigation.navigate("HarnessComment", props.target)}
      />
    </View>
  );
}

function Comment({ comment }: { readonly comment: TicketComment }) {
  const gt = useGT();
  if (comment.unreadable === true) {
    return (
      <AppText className="text-sm text-foreground-muted">
        {gt`This comment can't be shown. Open it in Invoyer.`}
      </AppText>
    );
  }
  return (
    <View className="gap-1">
      <View className="flex-row items-baseline gap-2">
        <AppText numberOfLines={1} className="min-w-0 shrink text-sm font-t3-medium">
          {comment.authorName === "" ? gt`Unknown author` : comment.authorName}
        </AppText>
        {comment.internal ? (
          <AppText className="text-xs font-t3-medium text-warning-foreground">
            {gt({ context: "comment not visible to the client" })`Internal`}
          </AppText>
        ) : null}
        <AppText className="flex-1 text-right text-xs text-foreground-muted">
          <RelativeTime timestamp={comment.createdAt} />
        </AppText>
      </View>
      <AppText
        selectable
        className={cn(
          "text-sm",
          comment.internal ? "text-foreground-secondary" : "text-foreground",
        )}
      >
        {commentText(comment.body)}
      </AppText>
    </View>
  );
}

/** How the handoff begins its line; the heading over it says the same. */
const CONFIRMATION = /^\s*coding-start confirmation\s*[:—–-]\s*/iu;

function Status({ ticket }: { readonly ticket: TicketDetail }) {
  const gt = useGT();
  const missing = gt`Not recorded`;
  const rows = [
    {
      title: gt`Coding-start confirmation`,
      text: handoffField(ticket.handoff, "Authorization")?.replace(CONFIRMATION, "") ?? missing,
    },
    // oxlint-disable-next-line t3code/no-untranslated-copy -- a name
    { title: "Git", text: handoffField(ticket.handoff, "Git") ?? missing },
  ];
  return (
    <View className="gap-4 px-2">
      {rows.map(({ title, text }) => (
        <View key={title} className="gap-1">
          <AppText className="text-xs font-t3-medium text-foreground-muted">{title}</AppText>
          <AppText selectable className="text-sm text-foreground">
            {text}
          </AppText>
        </View>
      ))}
    </View>
  );
}
