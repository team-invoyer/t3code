import { useAtomValue } from "@effect/atom-react";
import {
  accountStanding,
  type AccountStanding,
  openAiCopy,
  openAiStanding,
  percent,
  replacedEmail,
  resetLabel,
  type UsageWindow,
  windowShare,
} from "@t3tools/client-runtime/harness/accounts";
import type { Computer } from "@t3tools/client-runtime/harness/computers";
import { isOutdatedServer } from "@t3tools/client-runtime/state/server";
import type { HarnessAccountView, HarnessOpenAiAccount } from "@t3tools/contracts/harnessAccounts";
import { msg, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { Progress } from "../../components/ui/Progress";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";
import { computersAtom, harnessQueries } from "../../state/harness";
import { useEnvironmentQuery } from "../../state/query";
import { useConnectionsReady } from "../../state/workspace";
import { useSettingsPageBack } from "../settings/useSettingsPageBack";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";

/** Each computer's Claude accounts and its OpenAI account. They are changed on that computer, not here. */
export function AccountsScreen() {
  const gt = useGT();
  const goBack = useSettingsPageBack();
  const insets = useSafeAreaInsets();
  const computers = useAtomValue(computersAtom);
  const computersReady = useConnectionsReady();
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Accounts & usage`} onBack={goBack} />
      <ScreenContent surface="screen">
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-6 px-5 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        >
          {computers.length === 0 && computersReady ? (
            <EmptyState
              variant="plain"
              title={gt`No computer yet`}
              detail={gt`Add a computer in Settings first.`}
            />
          ) : null}
          {computers.map((computer) => (
            <ComputerAccounts key={computer.environmentId} computer={computer} />
          ))}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}

function ComputerAccounts({ computer }: { readonly computer: Computer }) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    harnessQueries.accounts({ environmentId: computer.environmentId, input: {} }),
  );
  const openAiAtom = harnessQueries.openAi({ environmentId: computer.environmentId, input: {} });
  const openAi = useEnvironmentQuery(openAiAtom);
  const outdated = useAtomValue(openAiAtom, isOutdatedServer);
  const nowSeconds = Math.floor(useNowMinuteMs() / 1000);
  const accounts = query.data?.accounts ?? null;
  // Limits read before the connection went say nothing about now.
  const problem = !computer.connected ? gt`Not connected` : (query.error ?? undefined);
  return (
    <ListSection title={computer.name} problem={problem} separated>
      {accounts === null ? (
        problem === undefined ? (
          <View className="items-center py-6">
            <AppActivityIndicator accessibilityLabel={gt`Reading the accounts…`} />
          </View>
        ) : null
      ) : (
        accounts.map((account) => (
          <Account
            key={account.id}
            account={account}
            standing={accountStanding(account, accounts, nowSeconds)}
            nowSeconds={nowSeconds}
          />
        ))
      )}
      {accounts === null || outdated ? null : openAi.data !== null ? (
        <OpenAi account={openAi.data} nowSeconds={nowSeconds} />
      ) : openAi.error !== null && computer.connected ? (
        <AccountRow name={OPEN_AI} standing={null}>
          <AppText className="text-sm text-foreground-muted">{openAi.error}</AppText>
        </AccountRow>
      ) : null}
    </ListSection>
  );
}

function standingText(
  account: HarnessAccountView,
  standing: AccountStanding,
  resolve: MessageResolver,
): { readonly text: string; readonly tone: "bad" | "warn" | "plain" } | null {
  switch (standing) {
    case "unconfirmed":
      return { text: resolve(msg`Not in use yet`), tone: "plain" };
    case "signedOut":
      return {
        text:
          replacedEmail(account) === null ? resolve(msg`Signed out`) : resolve(msg`Wrong account`),
        tone: "bad",
      };
    case "needsSignIn":
      return { text: resolve(msg`Needs a new token`), tone: "bad" };
    case "dry":
      return { text: resolve(msg`Out of usage`), tone: "bad" };
    case "near":
      return { text: resolve(msg`Near limit`), tone: "warn" };
    case "reserved":
      return {
        text: resolve(msg`${{ prefix: account.reservedFor ?? "" }} only`),
        tone: "plain",
      };
    case "takesNew":
      return { text: resolve(msg`Takes new work`), tone: "plain" };
    case "room":
      return null;
  }
}

const TONE_CLASS = {
  bad: "text-danger-foreground",
  warn: "text-warning-foreground",
  plain: "text-foreground-muted",
  good: "text-foreground-muted",
} as const;

const OPEN_AI = "OpenAI";

function Account(props: {
  readonly account: HarnessAccountView;
  readonly standing: AccountStanding;
  readonly nowSeconds: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const { account, nowSeconds } = props;
  const { fiveHour, sevenDay } = account.meter;
  const isMeasured = fiveHour !== null || sevenDay !== null;
  return (
    <AccountRow
      name={account.label}
      detail={isMeasured ? undefined : gt`Not measured yet`}
      standing={standingText(account, props.standing, m)}
    >
      {isMeasured ? (
        <>
          <Limit label={gt`5 h window`} window={fiveHour} nowSeconds={nowSeconds} />
          <Limit label={gt`This week`} window={sevenDay} nowSeconds={nowSeconds} />
        </>
      ) : null}
    </AccountRow>
  );
}

function AccountRow(props: {
  readonly name: string;
  readonly detail?: string | undefined;
  readonly standing: { readonly text: string; readonly tone: keyof typeof TONE_CLASS } | null;
  readonly children: ReactNode;
}) {
  const { standing } = props;
  return (
    <View className="gap-3 px-4 py-3">
      <View>
        <View className="flex-row items-baseline gap-3">
          <AppText className="min-w-0 flex-1 text-base font-t3-medium text-foreground">
            {props.name}
          </AppText>
          {standing === null ? null : (
            <AppText className={cn("text-xs font-t3-medium", TONE_CLASS[standing.tone])}>
              {standing.text}
            </AppText>
          )}
        </View>
        {props.detail === undefined ? null : (
          <AppText className="text-sm text-foreground-muted">{props.detail}</AppText>
        )}
      </View>
      {props.children}
    </View>
  );
}

/** The account that reviews pull requests for security. No chat runs on it. */
function OpenAi(props: { readonly account: HarnessOpenAiAccount; readonly nowSeconds: number }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const formatTime = useMessageTimeFormatter();
  const { account, nowSeconds } = props;
  const { short, tone, note } = openAiCopy(openAiStanding(account, nowSeconds), m, (resetsAt) =>
    resetLabel(resetsAt, nowSeconds, (iso) => formatTime(iso, Date.parse(iso)), locale),
  );
  const labels = { session: gt`5 h window`, weekly: gt`This week`, monthly: gt`This month` };
  const only = [gt`Security reviews only`, account.plan].filter(Boolean).join(" · ");
  const unknown =
    account.state === "signedIn" && !account.windows?.length
      ? gt`Codex did not tell its limits.`
      : null;
  return (
    <AccountRow name={OPEN_AI} detail={note ?? unknown ?? only} standing={{ text: short, tone }}>
      {account.windows?.map((window) => (
        <Limit
          key={window.kind}
          label={labels[window.kind]}
          window={window}
          nowSeconds={nowSeconds}
        />
      ))}
    </AccountRow>
  );
}

function Limit(props: {
  readonly label: string;
  readonly window: UsageWindow | null;
  readonly nowSeconds: number;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const formatTime = useMessageTimeFormatter();
  const { window, nowSeconds } = props;
  const used = percent(windowShare(window, nowSeconds));
  const resetsAt = window?.resetsAt ?? null;
  return (
    <View className="gap-1">
      <View className="flex-row items-baseline gap-3">
        <AppText className="min-w-0 flex-1 text-sm text-foreground">{props.label}</AppText>
        <AppText className="text-sm tabular-nums text-foreground-muted">
          {window === null
            ? gt`not measured yet`
            : resetsAt !== null && resetsAt > nowSeconds
              ? gt`${{ used }}% · resets ${{ time: resetLabel(resetsAt, nowSeconds, (iso) => formatTime(iso, Date.parse(iso)), locale) }}`
              : `${used}%`}
        </AppText>
      </View>
      {window === null ? null : <Progress label={props.label} percent={used} />}
    </View>
  );
}
