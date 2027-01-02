import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  type TestAnswer,
  type TestCard,
  testCard,
  type TestOpen,
  testRow,
} from "@t3tools/client-runtime/harness/test-card";
import { testOfTicket, testOnScreen } from "@t3tools/client-runtime/harness/tests";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HarnessTest,
  HarnessTestQuestion,
  HarnessTestRow,
} from "@t3tools/contracts/harnessTests";
import { useGT, useMessages } from "gt-react-native";
import { type ComponentRef, type ReactNode, useEffect, useRef } from "react";
import { type ScrollView, useWindowDimensions, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useScreenSight } from "../../components/ui/useScreenSight";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { deviceEnvironment } from "../../state/device";
import { computersAtom, harnessCommands, harnessQueries, testsAtom } from "../../state/harness";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScopeDenied } from "../../state/session";
import { testRemarkAtom, writeTestRemark } from "../../state/testRemarks";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useLargeText } from "./CardText";
import { CheckBar } from "./CheckBar";
import { HeldAnswer, useHeldTestAnswer } from "./HeldAnswer";
import { KeptRemark, writeIntoChat } from "./KeptRemark";
import { LiveCommands } from "./LiveCommands";
import { LivePictures } from "./LivePictures";
import { LiveStepNotice } from "./LiveStepNotice";
import { AnswerBar, NotLiveYet, useNotLiveYet } from "./NotLiveYet";
import { About, Checks, OwnersLines, Remarks, Security, TestNotice } from "./TestParts";
import { TestPictures } from "./TestPictures";
import { type TestLink, testShown } from "./testRoute";
import { TONE_TEXT } from "./testTones";
import { ticketName, useTicketTitle } from "./TicketName";
import { useCommandsFirst } from "./useCommandsFirst";
import { useOpenSimulator } from "./useOpenSimulator";
import { useRecordVisit } from "./useRecordVisit";
import { useTestAnswer } from "./useTestAnswer";
import { useTicketChat } from "./useTicketChat";
import { WholeText } from "./WholeText";

/** A ticket's newest test: its pictures, what the owner checks, and their answer. */
export function TestSheet({ route }: StaticScreenProps<TestLink>) {
  const gt = useGT();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const { ticket, threadId } = route.params;
  const { tests, read, old } = useAtomValue(testsAtom);
  const now = testOfTicket(tests, environmentId, ticket)?.test ?? null;
  const computer = useAtomValue(computersAtom).find(
    (candidate) => candidate.environmentId === environmentId,
  );
  const shown = testShown({
    found: now !== null,
    connected: computer?.connected,
    read: read.has(environmentId),
    old: old.has(environmentId),
  });
  const nothing = () => {
    if (computer !== undefined && shown === "away") {
      return (
        <EmptyState variant="plain" title={gt`${{ computer: computer.name }} is not connected.`} />
      );
    }
    if (shown === "reading") {
      return (
        <View className="items-center py-16">
          <AppActivityIndicator accessibilityLabel={gt`Reading the test…`} />
        </View>
      );
    }
    if (shown === "none" && threadId !== undefined) {
      return <ToChat environmentId={environmentId} threadId={threadId} />;
    }
    return <EmptyState variant="plain" title={gt`No test of ${{ ticket }}`} />;
  };
  return now === null ? (
    <Page title={ticket}>
      <ScreenScrollView contentInsetAdjustmentBehavior="automatic">{nothing()}</ScreenScrollView>
    </Page>
  ) : (
    <Test
      // The page stays when a link leads to another test, also to one of another computer.
      key={`${environmentId} ${ticket} ${now.run}`}
      environmentId={environmentId}
      now={now}
      connected={computer?.connected === true}
      computer={computer?.name ?? ""}
      old={old.has(environmentId)}
    />
  );
}

/** The chat takes the page's place, so that Back does not lead here again. */
function ToChat({
  environmentId,
  threadId,
}: {
  readonly environmentId: string;
  readonly threadId: string;
}) {
  const navigation = useNavigation();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the navigation lives outside React
  useEffect(() => {
    navigation.dispatch(StackActions.replace("Thread", { environmentId, threadId }));
  }, [navigation, environmentId, threadId]);
  return null;
}

function Page(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly children: ReactNode;
}) {
  const goBack = useWorkspaceBackNavigation();
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={props.title} subtitle={props.subtitle} onBack={goBack} />
      <ScreenContent surface="screen">{props.children}</ScreenContent>
    </View>
  );
}

function Test(props: {
  readonly environmentId: EnvironmentId;
  readonly now: HarnessTestRow;
  readonly connected: boolean;
  readonly computer: string;
  /** What shows is from before the connection was lost. */
  readonly old: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, now, connected } = props;
  const read = useEnvironmentQuery(
    harnessQueries.test({ environmentId, input: { ticket: now.ticket, run: now.run } }),
  );
  const test = read.data === null ? null : testOnScreen(now, read.data);
  const question = test?.question ?? null;
  const card = test === null ? null : testCard(test, m);
  const { newer, state, title } = testRow(now, m);
  const onTheWay = card?.checks === null ? card.onTheWay : null;
  const notLiveYet = useNotLiveYet(environmentId, now);
  const ticketTitle = useTicketTitle(environmentId, now.ticket);
  const standing = () => {
    // Its notice on the page says it, but not that it is merged already.
    if (now.liveStep !== undefined && question === null) {
      const { commands, state: step } = now.liveStep;
      if (step !== "done" && !(step === "waiting" && commands === true)) return undefined;
    }
    return [state.text, onTheWay].filter(Boolean).join(" · ");
  };
  return (
    <Page
      title={ticketName(now.ticket, ticketTitle ?? title)}
      subtitle={newer === null ? standing() : undefined}
    >
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-3 pb-6 pt-3"
      >
        {connected ? null : (
          <View className="px-4">
            <Notice
              tone="warning"
              message={gt`${{ computer: props.computer }} is not connected.`}
            />
          </View>
        )}
        {newer !== null ? (
          <EmptyState
            variant="plain"
            title={newer}
            detail={gt`${{ state: state.text }}. Update the app to see it.`}
          />
        ) : test === null || card === null ? (
          read.error !== null && connected ? (
            <View className="px-4">
              <ErrorBanner message={read.error} />
            </View>
          ) : (
            <View className="items-center py-16">
              <AppActivityIndicator accessibilityLabel={gt`Reading the test…`} />
            </View>
          )
        ) : (
          <Result
            environmentId={environmentId}
            test={test}
            card={card}
            connected={connected && !props.old}
            hasField={notLiveYet !== null}
          />
        )}
      </ScreenScrollView>
      {notLiveYet === null || newer !== null ? null : (
        <NotLiveYet ticket={now.ticket} chat={notLiveYet} />
      )}
      {test === null || card === null || question === null ? null : (
        <Answers
          key={question.requestId}
          environmentId={environmentId}
          test={test}
          question={question}
          card={card}
          canAnswer={connected && !props.old}
        />
      )}
    </Page>
  );
}

/** Why it can't go live stands at the answers, so here only what that leaves out. */
const isSaidAtAnswers = (
  { open, quiet }: NonNullable<TestCard["security"]>,
  hold: TestCard["securityHold"],
) => hold !== null && open.length === 0 && quiet === null;

function Result(props: {
  readonly environmentId: EnvironmentId;
  readonly test: HarnessTest;
  readonly card: TestCard;
  /** Its computer is there, and what shows is what it says now. */
  readonly connected: boolean;
  /** The owner can write about it although it asks nothing. */
  readonly hasField: boolean;
}) {
  const gt = useGT();
  const { card, environmentId, test } = props;
  const { check, latest } = card;
  const chat = useTicketChat(environmentId, test.ticket);
  const openThread = useOpenThread();
  // Above the answers the notes would take the room of the test itself.
  const large = useLargeText();
  const pictures =
    latest === null
      ? card.pictures
      : [
          { file: latest, caption: gt`What I see right now`, pair: null, side: null },
          ...card.pictures.filter(({ file }) => file !== latest),
        ];
  return (
    <>
      <View className="gap-3 px-4">
        <CheckBar bar={card.bar} />
        {large ? <Notes {...props} /> : null}
        {
          // How it stands is said under the page's title.
          card.checks !== null ? (
            <About about={card.about} />
          ) : card.reason === null ? null : (
            <AppText selectable className={cn("text-base", TONE_TEXT[card.reason.tone])}>
              {card.reason.text}
            </AppText>
          )
        }
        {card.about.some((words) => typeof words !== "string" && "saidAt" in words) ? (
          <View>
            <AppText className="text-base text-foreground">{card.headline}</AppText>
            <About about={card.about} />
          </View>
        ) : null}
        <KeptRemark
          environmentId={environmentId}
          ticket={test.ticket}
          question={test.question}
          hasField={props.hasField}
          toChat={
            chat === null
              ? null
              : (text) => {
                  writeIntoChat({ environmentId, threadId: chat }, text);
                  openThread({ environmentId: String(environmentId), threadId: String(chat) });
                }
          }
        />
        <LiveStepNotice
          environmentId={environmentId}
          test={test}
          step={card.liveStep}
          connected={props.connected}
        />
        {card.asksBesides === null ? null : (
          // The button that says yes to it is always in reach, so it stands before the pictures.
          <WholeText text={card.asksBesides} className="text-base text-foreground" />
        )}
      </View>
      {pictures.length > 0 ? (
        <TestPictures environmentId={environmentId} test={test} pictures={pictures} />
      ) : card.noScreenReason === null ? null : (
        <AppText className="px-4 text-sm text-foreground-secondary">{card.noScreenReason}</AppText>
      )}
      {card.livePictures === null ? null : <LivePictures at={card.livePictures} />}
      <View className="gap-4 px-4 pt-2.5">
        {card.checks === null ? null : <Checks checks={card.checks} />}
        {check === null ? null : (
          <View className="gap-2">
            <View className="flex-row flex-wrap items-center gap-2.5">
              <View className="min-w-0 grow">
                <AppText accessibilityRole="header" className="text-lg font-t3-bold">
                  {gt`Your check`}
                </AppText>
                {check.minutes === null ? null : (
                  <AppText className="text-xs text-foreground-secondary">{check.minutes}</AppText>
                )}
              </View>
              {check.open === null ? null : (
                <Open environmentId={environmentId} test={test} open={check.open} />
              )}
            </View>
            <OwnersLines lines={check.lines} />
          </View>
        )}
        {card.security === null || isSaidAtAnswers(card.security, card.securityHold) ? null : (
          <Security security={card.security} />
        )}
        {card.remarks.map((remarks) => (
          <Remarks key={remarks.title} {...remarks} />
        ))}
        {card.goesLive === null || test.question?.away?.waits === true ? null : (
          <WholeText text={card.goesLive} className="text-xs text-foreground-secondary" />
        )}
      </View>
    </>
  );
}

/** Where the owner looks: the test address, or the simulator with the app on it. */
function Open({
  environmentId,
  test,
  open,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: HarnessTest;
  readonly open: TestOpen;
}): ReactNode {
  const gt = useGT();
  const computer = useAtomValue(computersAtom).find(
    (candidate) => candidate.environmentId === environmentId,
  )?.name;
  switch (open.kind) {
    case "page":
      return (
        <View className="max-w-full shrink gap-1">
          <View className="max-w-full self-end">
            <Button
              size="compact"
              label={open.label}
              onPress={() => void tryOpenWebLink(open.url)}
            />
          </View>
          {open.account === null ? null : (
            <AppText selectable className="text-xs text-foreground-secondary">
              {open.account}
            </AppText>
          )}
        </View>
      );
    case "simulator":
      // It opens in the chat that asks.
      return test.question === null ? null : (
        <OpenSimulator
          environmentId={environmentId}
          threadId={test.question.threadId}
          simulator={open.simulator}
          label={open.label}
        />
      );
    case "installer":
      return (
        <AppText className="w-full text-xs text-foreground-secondary">
          {gt`You check it on ${{ computer: computer ?? "" }}: this app does not run on a phone.`}
        </AppText>
      );
    case "none":
      return <WholeText text={open.reason} className="w-full text-xs text-foreground-secondary" />;
  }
}

function OpenSimulator(props: Parameters<typeof useOpenSimulator>[0] & { readonly label: string }) {
  const navigation = useNavigation();
  const { environmentId, threadId, simulator } = props;
  const { busy, error, press } = useOpenSimulator(props, {
    open: useAtomCommand(deviceEnvironment.open, { reportFailure: false }),
    act: useAtomCommand(deviceEnvironment.action, { reportFailure: false }),
    show: (deviceKey) =>
      navigation.navigate("ThreadDevicePreview", {
        environmentId: String(environmentId),
        threadId: String(threadId),
        deviceKey,
      }),
  });
  return (
    <View className="shrink gap-1">
      <Button
        size="compact"
        label={props.label}
        accessibilityHint={simulator.name}
        loading={busy}
        onPress={press}
      />
      {error === null ? null : (
        <AppText accessibilityRole="alert" className="text-xs text-danger-foreground">
          {error}
        </AppText>
      )}
    </View>
  );
}

/** What to know before answering. */
function Notes({
  environmentId,
  test,
  card: { away, held, risky, asksAgain },
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: HarnessTest;
  readonly card: Pick<TestCard, "away" | "held" | "risky" | "asksAgain">;
  readonly connected: boolean;
}) {
  return (
    <>
      {away === null ? null : <TestNotice {...away} tone="warning" />}
      {test.question === null ? null : (
        <HeldAnswer
          environmentId={environmentId}
          test={test}
          question={test.question}
          held={held}
          connected={connected}
        />
      )}
      {risky === null ? null : (
        <AppText className="px-1 text-xs text-foreground-secondary">{risky}</AppText>
      )}
      {asksAgain === null ? null : (
        <AppText className="px-1 text-xs text-foreground">{asksAgain}</AppText>
      )}
    </>
  );
}

/** Up to here two answers stand side by side in equal halves. */
const HALF_LABEL_MAX = 20;

/** The question's options as buttons, within reach of the thumb. */
function Answers({
  environmentId,
  test,
  question,
  card,
  canAnswer,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: HarnessTest;
  readonly question: HarnessTestQuestion;
  readonly card: Pick<
    TestCard,
    | "answers"
    | "away"
    | "commands"
    | "held"
    | "into"
    | "refused"
    | "risky"
    | "asksAgain"
    | "runsOn"
    | "securityHold"
    | "goesLive"
  >;
  readonly canAnswer: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { fontScale } = useWindowDimensions();
  const large = useLargeText();
  const recordVisit = useRecordVisit();
  const mayAnswer = useAtomValue(harnessCommands.answerTest.permissionAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthAccessWriteScope);
  const { ticket, run, revision } = test;
  const { requestId, options } = question;
  const { sending, error, answer } = useTestAnswer(
    { environmentId, ticket, run, requestId, options },
    {
      canAnswer: canAnswer && mayAnswer,
      send: useAtomCommand(harnessCommands.answerTest, { reportFailure: false }),
      onAnswered: () => {
        recordVisit({ environmentId, threadId: question.threadId });
        if (navigation.isFocused()) navigation.goBack();
      },
    },
  );
  const { takeBack } = useHeldTestAnswer(environmentId, test, question, canAnswer);
  const { text: written } = useAtomValue(testRemarkAtom(environmentId, ticket));
  const sayWhatIsWrong = () => {
    // While the owner writes, the checks can end: a yes that waits for them must not count any more.
    takeBack?.();
    if (written !== "") writeTestRemark(environmentId, ticket, { text: written, asked: requestId });
    navigation.navigate("HarnessTestNotRight", {
      environmentId: String(environmentId),
      ticket,
      asked: { run, requestId: String(requestId) },
    });
  };
  const { commands } = card;
  const trouble = error ?? card.refused;
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const first = useCommandsFirst(commands, {
    screen: useScreenSight(),
    now: () => Date.now(),
    scrollTo: (y) => scroller.current?.scrollTo({ y }),
  });
  const others = card.answers.filter(({ main }) => !main);
  const halves = fontScale <= 1.1 && others.every(({ text }) => text.length <= HALF_LABEL_MAX);
  const button = ({ label, main, needsText, runsCommands, text }: TestAnswer) => (
    <Button
      key={label}
      fullWidth
      answers={`${requestId} ${revision}`}
      tone={main ? "primary" : "secondary"}
      label={text}
      loading={sending === label}
      disabled={(answer === null && sending !== label) || (runsCommands && !first.isWhole)}
      accessibilityHint={
        runsCommands && first.more !== null
          ? gt`Show all ${{ count: commands.length }} commands`
          : undefined
      }
      onPress={() => {
        if (needsText) return sayWhatIsWrong();
        const send = () => answer?.(label);
        if (runsCommands) first.press(send);
        else send();
      }}
    />
  );
  return (
    <AnswerBar>
      {large ? null : (
        <Notes environmentId={environmentId} test={test} card={card} connected={canAnswer} />
      )}
      {trouble === null ? null : <ErrorBanner message={trouble} />}
      {canAnswer && denied ? (
        <AppText className="px-1 text-xs text-foreground-secondary">
          {gt`This phone may only read. Pair it again with full access.`}
        </AppText>
      ) : null}
      <LiveCommands commands={commands} first={first} scroller={scroller} />
      {card.runsOn === null ? null : (
        <AppText className="px-1 text-xs text-foreground-secondary">{card.runsOn}</AppText>
      )}
      {card.into === null ? null : (
        <WholeText text={card.into} className="px-1 text-sm text-foreground" />
      )}
      {card.goesLive === null || question.away?.waits !== true ? null : (
        <WholeText text={card.goesLive} className="px-1 text-sm text-foreground-secondary" />
      )}
      {card.securityHold === null ? null : (
        <AppText className={cn("px-1 text-sm", TONE_TEXT[card.securityHold.tone])}>
          {card.securityHold.text}
        </AppText>
      )}
      {card.answers.filter(({ main }) => main).map(button)}
      <View className="flex-row flex-wrap gap-2">
        {others.map((other) => (
          <View
            key={other.label}
            className="grow"
            style={halves ? { flexBasis: "40%" } : undefined}
          >
            {button(other)}
          </View>
        ))}
      </View>
    </AnswerBar>
  );
}
