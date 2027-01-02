import {
  accountInTrouble,
  accountStanding,
  type AccountStanding,
  afterRemoval,
  canConfirm,
  isLogin,
  labels,
  loginTrouble,
  percent,
  replacedEmail,
  reservedPrefixes,
  resetLabel,
  roomiest,
  ticketPattern,
} from "@t3tools/client-runtime/harness/accounts";
import {
  ALWAYS_RESERVED_TICKET_PREFIXES,
  type HarnessAccountList,
  type HarnessAccountView,
} from "@t3tools/contracts/harnessAccounts";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDayAwareTimestamp, formatShortTimestamp } from "~/timestampFormat";

import { useOtherComputer } from "../computers";
import { AccountCardFrame, NotMeasured, WindowMeter } from "./AccountCardFrame";
import { AddAccountDialog } from "./AddAccountDialog";
import {
  HarnessBorderedList,
  HarnessListRow,
  HarnessNotice,
  HarnessPage,
  HarnessPill,
  type HarnessTone,
} from "./HarnessParts";
import { useHarnessAccountsClient, type HarnessDataState } from "./harnessAccountsClient";
import { IdentityDialog } from "./IdentityDialog";
import { LoginDialog } from "./LoginSteps";
import { OpenAiCard } from "./OpenAiCard";

export function useNowSeconds(): number {
  return Math.floor(Date.parse(useNowMinute()) / 1000);
}

function StandingPill({
  standing,
  account,
}: {
  standing: AccountStanding;
  account: HarnessAccountView;
}) {
  const gt = useGT();
  const pills: Partial<Record<AccountStanding, [HarnessTone, string]>> = {
    unconfirmed: ["neutral", gt`Not in use yet`],
    signedOut: [
      "destructive",
      replacedEmail(account) === null ? gt`Signed out` : gt`Wrong account`,
    ],
    needsSignIn: ["destructive", gt`Needs a new token`],
    dry: ["destructive", gt`Out of usage`],
    near: ["warning", gt`Near limit`],
    reserved: ["info", gt`${{ prefix: account.reservedFor ?? "" }} only`],
    takesNew: ["success", gt`Takes new work`],
  };
  const pill = pills[standing];
  return pill ? <HarnessPill tone={pill[0]}>{pill[1]}</HarnessPill> : null;
}

/** Who the account signs in as, and that its Chrome did not answer. */
function AccountLine({ account, nowSeconds }: { account: HarnessAccountView; nowSeconds: number }) {
  const gt = useGT();
  const m = useMessages();
  const computer = useOtherComputer()?.name;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { chrome, signedInAs } = account;
  const confirmed = account.identity?.email ?? account.identity?.organizationId ?? null;
  if (account.kind === "token") {
    return confirmed ? gt`Token in Keychain · ${{ who: confirmed }}` : gt`Token in Keychain`;
  }
  // An older server does not tell it.
  if (signedInAs === undefined) {
    if (confirmed) return gt`Signed in as ${{ who: confirmed }} · Chrome`;
    return computer === undefined
      ? gt`Signed in on this Mac · Chrome`
      : gt`Signed in on ${{ computer }} · Chrome`;
  }
  const before = replacedEmail(account);
  if (before !== null) {
    return gt`Signed in as ${{ now: signedInAs ?? "" }}, not ${{ confirmed: before }}`;
  }
  if (isLogin(account) && account.meter.status === "needsSignIn" && confirmed !== null) {
    return gt`Last signed in as ${{ who: confirmed }}`;
  }
  if (isLogin(account) && signedInAs === null) return gt`Nobody signed in yet`;
  const who =
    signedInAs !== null
      ? gt`Signed in as ${{ who: signedInAs }}`
      : computer === undefined
        ? gt`Signed in on this Mac`
        : gt`Signed in on ${{ computer }}`;
  if (chrome?.state !== "missing" || chrome.at === null) return who;
  const time = formatDayAwareTimestamp(
    new Date(chrome.at * 1000).toISOString(),
    timestampFormat,
    nowSeconds * 1000,
    undefined,
    m,
  );
  // Two blocks, so a narrow card breaks the line between them.
  return (
    <>
      <span className="inline-block whitespace-pre-wrap">{`${who} · `}</span>
      <span className="inline-block">{gt`Chrome did not answer ${{ time }}`}</span>
    </>
  );
}

function AccountCard(props: {
  readonly account: HarnessAccountView;
  readonly accounts: ReadonlyArray<HarnessAccountView>;
  readonly nowSeconds: number;
  /** Null when this device may not. */
  readonly onRemove: (() => void) | null;
  readonly onIdentity: (() => void) | null;
  readonly onSignedIn: (() => void) | null;
  readonly onSignIn: (() => void) | null;
}) {
  const gt = useGT();
  const { account } = props;
  const standing = accountStanding(account, props.accounts, props.nowSeconds);
  const avatarTone =
    account.kind === "signedIn"
      ? "bg-primary text-card"
      : account.reservedFor !== null
        ? "bg-info-subtle text-info"
        : "bg-secondary text-label-primary";
  const login = isLogin(account);
  return (
    <AccountCardFrame
      id={account.id}
      name={account.label}
      avatarClassName={avatarTone}
      line={<AccountLine account={account} nowSeconds={props.nowSeconds} />}
      pill={<StandingPill standing={standing} account={account} />}
      actions={
        <>
          {!login && account.meter.status === "needsSignIn" && props.onSignedIn !== null ? (
            <Button size="xs" variant="outline" data-signed-in-again onClick={props.onSignedIn}>
              <T>Signed in again</T>
            </Button>
          ) : null}
          {login && props.onSignIn !== null ? (
            <Button size="xs" variant="outline" onClick={props.onSignIn}>
              {canConfirm(account) ? <T>Confirm</T> : <T>Sign in</T>}
            </Button>
          ) : null}
          {account.kind === "token" && props.onIdentity !== null ? (
            <Button size="xs" variant="ghost" onClick={props.onIdentity}>
              <T>Signs in as…</T>
            </Button>
          ) : null}
          {(login || account.kind === "token") && props.onRemove !== null ? (
            <Button size="xs" variant="ghost-destructive" onClick={props.onRemove}>
              <T>Remove</T>
            </Button>
          ) : null}
        </>
      }
    >
      <NotMeasured windows={[account.meter.fiveHour, account.meter.sevenDay]} />
      <WindowMeter
        label={gt`5 h window`}
        window={account.meter.fiveHour}
        nowSeconds={props.nowSeconds}
        warnAt={0.9}
      />
      <WindowMeter
        label={gt`This week`}
        window={account.meter.sevenDay}
        nowSeconds={props.nowSeconds}
        warnAt={0.9}
      />
      {account.chrome?.state === "missing" && loginTrouble(account) === null ? (
        <p className="text-label-primary">
          <T>Open its Chrome window and check that the Claude extension is signed in.</T>
        </p>
      ) : null}
    </AccountCardFrame>
  );
}

/** The accounts a chat can move between: usable, and not kept for the tickets of one prefix. */
const openAccounts = (accounts: ReadonlyArray<HarnessAccountView>) =>
  accounts.filter((account) => account.reservedFor === null && loginTrouble(account) === null);

function RoutingRules({ list }: { list: HarnessAccountList }) {
  const gt = useGT();
  const main = list.accounts.find((account) => account.kind === "signedIn" && !isLogin(account));
  // An unconfirmed or signed-out login runs nothing, but its prefix is kept for it.
  const inUse = list.accounts.filter((account) => loginTrouble(account) === null);
  const open = openAccounts(list.accounts);
  const openLogins = open.filter(isLogin);
  const prefixes = [
    ...new Set([...reservedPrefixes(list.accounts), ...ALWAYS_RESERVED_TICKET_PREFIXES]),
  ];
  const on = (accounts: ReadonlyArray<HarnessAccountView>, prefix: string) =>
    accounts.filter((account) => account.reservedFor === prefix);
  const tag = (prefix: string) => (
    <span className="rounded-sm bg-secondary px-1.5 font-mono text-2xs/4 text-label-primary">
      {ticketPattern(prefix)}
    </span>
  );
  const rows: Array<{ id: string; when: ReactNode; runOn: string }> = [
    // First, because a token account of the same prefix has no Chrome.
    ...prefixes
      .filter((prefix) => on(list.accounts, prefix).some(isLogin))
      .map((prefix) => {
        const logins = on(inUse, prefix).filter(isLogin);
        return {
          id: `chrome-${prefix}`,
          when: (
            <span className="flex flex-wrap items-center gap-1.5">
              <T>Session uses Chrome, ticket is</T>
              {tag(prefix)}
            </span>
          ),
          runOn:
            logins.length > 0
              ? gt`${{ account: labels(logins) }} (signed in)`
              : gt`Nothing until ${{ account: labels(on(list.accounts, prefix).filter(isLogin)) }} is signed in`,
        };
      }),
    ...prefixes.map((prefix) => ({
      id: `reserved-${prefix}`,
      when: (
        <span className="flex flex-wrap items-center gap-1.5">
          <T>Ticket is</T>
          {tag(prefix)}
        </span>
      ),
      runOn:
        on(list.accounts, prefix).length > 0
          ? gt`${{ account: labels(on(list.accounts, prefix)) }} only`
          : gt`Nothing until you add a ${{ prefix }} account`,
    })),
    {
      id: "chrome",
      when: gt`Session uses Chrome`,
      runOn:
        openLogins.length > 0
          ? gt`${{ accounts: [main?.label ?? "Main", ...openLogins.map((account) => account.label)].join(", ") }}, most room first`
          : gt`${{ account: main?.label ?? "Main" }} (signed in)`,
    },
    ...(open.length > 1
      ? [
          {
            id: "pinned",
            when: gt`Pinned by you`,
            runOn: gt`The pinned account`,
          },
          {
            id: "else",
            when: gt`Anything else`,
            runOn: gt`Most headroom of ${{ accounts: labels(open) }}`,
          },
        ]
      : [
          {
            id: "else",
            when: gt`Anything else`,
            runOn: labels(open),
          },
        ]),
  ];
  return (
    <section className="flex flex-col gap-2 pt-4">
      <h2 className="text-harness-nav font-semibold text-label-primary">
        <T>Which account runs what</T>
      </h2>
      <HarnessBorderedList className="@container">
        <div className="hidden h-7.5 shrink-0 items-center gap-2.5 border-b border-border text-2xs/3.5 font-medium text-label-secondary @3xl:flex">
          <span className="w-5 shrink-0">#</span>
          <span className="grow">
            <T>When</T>
          </span>
          <span className="w-55 shrink-0">
            <T>Run on</T>
          </span>
        </div>
        {rows.map((row, index) => (
          <HarnessListRow
            key={row.id}
            className="h-auto min-h-9 flex-wrap gap-y-0.5 py-2 @3xl:flex-nowrap"
          >
            <span className="w-5 shrink-0 font-mono text-2xs/3.5 text-label-tertiary">
              {index + 1}
            </span>
            <span className="min-w-0 flex-1 text-label-primary">{row.when}</span>
            <span className="w-full shrink-0 ps-7.5 font-semibold wrap-anywhere text-label-primary @3xl:w-55 @3xl:ps-0">
              {row.runOn}
            </span>
          </HarnessListRow>
        ))}
      </HarnessBorderedList>
    </section>
  );
}

function Headline({ list, nowSeconds }: { list: HarnessAccountList; nowSeconds: number }) {
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const trouble = accountInTrouble(list.accounts, nowSeconds);
  const next = roomiest(
    list.accounts.filter((account) => account.id !== trouble?.account.id),
    nowSeconds,
  );
  // Tickets of a prefix stay on its account, and one account alone has nowhere to move to.
  const canMove =
    openAccounts(list.accounts).length > 1 && (trouble?.account.reservedFor ?? null) === null;
  // Its chats stop there until the owner acts; none of them moves.
  const signedOut = trouble?.standing === "signedOut";
  const reset = signedOut ? null : trouble?.account.meter.fiveHour;
  const title =
    trouble === null
      ? gt`Every Claude account has room`
      : trouble.standing === "near"
        ? gt`${{ account: trouble.account.label }} is near its limit`
        : trouble.standing === "dry"
          ? gt`${{ account: trouble.account.label }} is out of usage`
          : trouble.standing === "signedOut"
            ? replacedEmail(trouble.account) === null
              ? gt`${{ account: trouble.account.label }} is signed out`
              : gt`${{ account: trouble.account.label }} is signed in as somebody else`
            : gt`${{ account: trouble.account.label }} needs a new token`;
  const notes = [
    reset && reset.resetsAt > nowSeconds
      ? gt`resets ${{ time: resetLabel(reset.resetsAt, nowSeconds, (iso) => formatShortTimestamp(iso, timestampFormat), locale) }}`
      : null,
    next && !signedOut && canMove
      ? gt`moves to ${{ account: next.label }} at ${{ share: percent(list.switchAt) }}%`
      : null,
  ].filter((note): note is string => note !== null);
  return (
    <div className="flex flex-wrap items-baseline gap-x-2.5 pb-3.5">
      <p className="text-lg/6 font-semibold wrap-anywhere text-label-primary">{title}</p>
      <p className="wrap-anywhere text-label-secondary">{notes.join(" · ")}</p>
    </div>
  );
}

function RemovalNote(props: {
  readonly account: HarnessAccountView;
  readonly accounts: ReadonlyArray<HarnessAccountView>;
}) {
  const gt = useGT();
  const computer = useOtherComputer()?.name;
  const { account } = props;
  const prefix = account.reservedFor ?? "";
  const after = afterRemoval(account, props.accounts);
  if (!isLogin(account)) {
    return after === "wait" ? (
      gt`Its token is deleted from Keychain. ${{ prefix }} tickets do not run until another ${{ prefix }} account is added or signed in.`
    ) : (
      <T>
        Its token is deleted from Keychain. Sessions on it move to another account; a session pinned
        to it no longer runs.
      </T>
    );
  }
  const removed =
    computer === undefined
      ? gt`Its sign-in on this Mac is removed.`
      : gt`Its sign-in on ${{ computer }} is removed.`;
  const then = {
    goOn: gt`Its chats go on with another account and its Chrome.`,
    goToOpen: gt`${{ prefix }} tickets go on with Main and the other open accounts, and their Chrome.`,
    chromeWaits: gt`${{ prefix }} chats that need Chrome do not run until another ${{ prefix }} login is signed in, the others go on.`,
    wait: gt`${{ prefix }} tickets do not run until another ${{ prefix }} login is signed in.`,
  }[after];
  return `${removed} ${then}`;
}

function AccountsBody(props: {
  readonly state: HarnessDataState<HarnessAccountList>;
  readonly children: (list: HarnessAccountList) => ReactNode;
}) {
  const { state } = props;
  if (state.kind === "unwired") {
    return (
      <HarnessNotice>
        <T>This server does not serve Claude accounts yet.</T>
      </HarnessNotice>
    );
  }
  if (state.kind === "loading") {
    return (
      <HarnessNotice>
        <T>Reading accounts…</T>
      </HarnessNotice>
    );
  }
  if (state.kind === "failed") return <HarnessNotice>{state.detail}</HarnessNotice>;
  return props.children(state.value);
}

/** 05 Accounts & usage, with 05b Add account as its dialog. */
export function AccountsPage() {
  const gt = useGT();
  const client = useHarnessAccountsClient();
  const nowSeconds = useNowSeconds();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<HarnessAccountView | null>(null);
  const [removalRuns, setRemovalRuns] = useState(false);
  const [signingIn, setSigningIn] = useState<HarnessAccountView | null>(null);
  const [identityOf, setIdentityOf] = useState<HarnessAccountView | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const list = client.accounts.kind === "ready" ? client.accounts.value : null;
  // A failed reading leaves the last numbers, and the page has nothing to say about it.
  const measure = useEffectEvent(() => void client.measure().catch(() => undefined));
  const shown = list !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- has the server read the limits once the page shows a computer's accounts
  useEffect(() => {
    if (shown) measure();
  }, [shown]);

  const { add, remove: removeAccount, setIdentity, markSignedIn, logins } = client;
  const remove = async (account: HarnessAccountView) => {
    if (removeAccount === null) return;
    setRemoveError(null);
    setRemovalRuns(true);
    try {
      await removeAccount(account.id);
      setRemoving(null);
    } catch (cause) {
      setRemoveError(cause instanceof Error ? cause.message : String(cause));
    }
    setRemovalRuns(false);
  };
  const signedIn = async (account: HarnessAccountView) => {
    if (markSignedIn === null) return;
    setSignInError(null);
    try {
      await markSignedIn(account.id);
    } catch (cause) {
      setSignInError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <HarnessPage
      title={gt`Accounts & usage`}
      action={
        add === null ? undefined : (
          <Button size="xs-pill" disabled={list === null} onClick={() => setAdding(true)}>
            <T>Add account</T>
          </Button>
        )
      }
    >
      <AccountsBody state={client.accounts}>
        {(ready) => (
          <>
            <Headline list={ready} nowSeconds={nowSeconds} />
            {signInError ? (
              <p role="alert" className="text-destructive">
                {signInError}
              </p>
            ) : null}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3">
              {ready.accounts.map((account) => (
                <AccountCard
                  key={account.id}
                  account={account}
                  accounts={ready.accounts}
                  nowSeconds={nowSeconds}
                  onRemove={
                    removeAccount === null
                      ? null
                      : () => {
                          setRemoveError(null);
                          setRemoving(account);
                        }
                  }
                  onIdentity={setIdentity === null ? null : () => setIdentityOf(account)}
                  onSignIn={logins === null ? null : () => setSigningIn(account)}
                  onSignedIn={markSignedIn === null ? null : () => void signedIn(account)}
                />
              ))}
              {client.openAi === null ? null : (
                <OpenAiCard openAi={client.openAi} nowSeconds={nowSeconds} />
              )}
            </div>
            <RoutingRules list={ready} />
          </>
        )}
      </AccountsBody>
      <AddAccountDialog open={adding && add !== null} onOpenChange={setAdding} />
      <IdentityDialog
        account={setIdentity === null ? null : identityOf}
        onClose={() => setIdentityOf(null)}
      />
      <LoginDialog account={signingIn} logins={logins} onClose={() => setSigningIn(null)} />
      <AlertDialog
        open={removing !== null && removeAccount !== null}
        onOpenChange={(open) => !open && !removalRuns && setRemoving(null)}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ account: removing?.label ?? "" }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {removing === null ? null : (
                <RemovalNote account={removing} accounts={list?.accounts ?? []} />
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {removeError ? (
            <p role="alert" className="px-6 pb-4 text-sm text-destructive">
              {removeError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={removalRuns} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={removalRuns}
              onClick={() => removing && void remove(removing)}
            >
              {removalRuns ? <T>Removing…</T> : <T>Remove account</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </HarnessPage>
  );
}
