import {
  ALWAYS_RESERVED_TICKET_PREFIXES,
  type HarnessAccountList,
  type HarnessAccountView,
} from "@t3tools/contracts/harnessAccounts";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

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
import { cn } from "~/lib/utils";
import { formatDayAwareTimestamp } from "~/timestampFormat";

import {
  accountInTrouble,
  accountStanding,
  afterRemoval,
  canConfirm,
  initialOf,
  isLogin,
  labels,
  loginTrouble,
  percent,
  replacedEmail,
  reservedPrefixes,
  resetLabel,
  roomiest,
  ticketPattern,
  windowShare,
  type AccountStanding,
} from "./accountsView";
import { AddAccountDialog } from "./AddAccountDialog";
import {
  HarnessBorderedList,
  HarnessListRow,
  HarnessMeterBar,
  HarnessNotice,
  HarnessPage,
  HarnessPill,
  HarnessSectionHeader,
  type HarnessTone,
} from "./HarnessParts";
import { useHarnessAccountsClient, type HarnessDataState } from "./harnessAccountsClient";
import { IdentityDialog } from "./IdentityDialog";
import { LoginDialog } from "./LoginSteps";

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

function WindowMeter(props: {
  readonly label: string;
  readonly window: HarnessAccountView["meter"]["fiveHour"];
  readonly nowSeconds: number;
  readonly warnAt: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const share = windowShare(props.window, props.nowSeconds);
  const tone = share >= 1 ? "destructive" : share >= props.warnAt ? "warning" : "success";
  const resets =
    props.window && props.window.resetsAt > props.nowSeconds
      ? gt` · resets ${{ time: resetLabel(props.window.resetsAt, props.nowSeconds, timestampFormat, locale) }}`
      : "";
  return (
    <div className="flex flex-col gap-1">
      <div className="flex">
        <p className="grow text-label-primary">{props.label}</p>
        <p
          className={cn(
            "font-mono text-2xs/4",
            tone === "warning"
              ? "text-warning"
              : tone === "destructive"
                ? "text-destructive"
                : "text-label-secondary",
          )}
        >
          {props.window === null ? gt`not measured yet` : `${percent(share)}%${resets}`}
        </p>
      </div>
      <HarnessMeterBar share={share} tone={tone} label={props.label} />
    </div>
  );
}

/** Who the account signs in as and, for one with Chrome, what its Chrome did last. */
function AccountLine({ account, nowSeconds }: { account: HarnessAccountView; nowSeconds: number }) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { chrome, signedInAs } = account;
  const confirmed = account.identity?.email ?? account.identity?.organizationId ?? null;
  if (account.kind === "token") {
    return confirmed ? gt`Token in Keychain · ${{ who: confirmed }}` : gt`Token in Keychain`;
  }
  // An older server tells neither.
  if (signedInAs === undefined) {
    return confirmed
      ? gt`Signed in as ${{ who: confirmed }} · Chrome`
      : gt`Signed in on this Mac · Chrome`;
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
    signedInAs === null ? gt`Signed in on this Mac` : gt`Signed in as ${{ who: signedInAs }}`;
  if (isLogin(account) && account.identity === null) return who;
  const time =
    chrome?.at == null
      ? null
      : formatDayAwareTimestamp(
          new Date(chrome.at * 1000).toISOString(),
          timestampFormat,
          nowSeconds * 1000,
          undefined,
          m,
        );
  const seen =
    time === null || chrome?.state === "unused"
      ? gt`Chrome not used yet`
      : chrome?.state === "missing"
        ? gt`Chrome did not answer ${{ time }}`
        : gt`Chrome answered ${{ time }}`;
  // Two blocks, so a narrow card breaks the line between them.
  return (
    <>
      <span className="inline-block whitespace-pre-wrap">{`${who} · `}</span>
      <span className="inline-block">{seen}</span>
    </>
  );
}

/** What the owner does next about a login that runs nothing, or about a silent Chrome. */
function NextStep({
  account,
  standing,
  canSignIn,
}: {
  account: HarnessAccountView;
  standing: AccountStanding;
  canSignIn: boolean;
}) {
  const gt = useGT();
  let next: string | null = null;
  if (standing === "unconfirmed" || standing === "signedOut") {
    if (canSignIn) {
      const confirmable = canConfirm(account);
      if (standing === "unconfirmed") {
        next = confirmable ? gt`Confirm the account to use it.` : gt`Sign it in to use it.`;
      } else {
        next = confirmable
          ? gt`Nothing runs on it. Confirm the account or sign in again.`
          : gt`Nothing runs on it. Sign it in again.`;
      }
    }
  } else if (account.chrome?.state === "missing") {
    next = gt`Open its Chrome window and check that the Claude extension is signed in.`;
  }
  return next === null ? null : <p className="text-label-primary">{next}</p>;
}

function AccountCard(props: {
  readonly account: HarnessAccountView;
  readonly accounts: ReadonlyArray<HarnessAccountView>;
  readonly switchAt: number;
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
    <div
      className="flex min-w-0 flex-col gap-2 rounded-harness-card border border-border p-3"
      data-harness-account={account.id}
    >
      <div className="flex items-center gap-2">
        <div
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-xl text-2xs/3.5 font-semibold",
            avatarTone,
          )}
          aria-hidden="true"
        >
          {initialOf(account.label)}
        </div>
        <div className="flex min-w-0 grow flex-col">
          <p className="text-harness-nav font-semibold wrap-anywhere text-label-primary">
            {account.label}
          </p>
          <p className="text-2xs/3.5 wrap-anywhere text-label-secondary">
            <AccountLine account={account} nowSeconds={props.nowSeconds} />
          </p>
        </div>
        <StandingPill standing={standing} account={account} />
      </div>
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
      <NextStep account={account} standing={standing} canSignIn={props.onSignIn !== null} />
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-2">
        <p className="grow text-label-secondary">
          {account.reservedFor !== null ? (
            <span className="font-mono">{ticketPattern(account.reservedFor)}</span>
          ) : (
            gt`moves at ${{ share: percent(props.switchAt) }}%`
          )}
        </p>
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
      </div>
    </div>
  );
}

function RoutingRules({ list }: { list: HarnessAccountList }) {
  const gt = useGT();
  const main = list.accounts.find((account) => account.kind === "signedIn" && !isLogin(account));
  // An unconfirmed or signed-out login runs nothing, but its prefix is kept for it.
  const inUse = list.accounts.filter((account) => loginTrouble(account) === null);
  const open = inUse.filter((account) => account.reservedFor === null);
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
  const rows: Array<{ id: string; when: ReactNode; runOn: string; why: string }> = [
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
          why: gt`Never in another account's Chrome`,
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
          ? gt`${{ account: labels(on(list.accounts, prefix)) }} only, never others`
          : gt`Nothing until you add a ${{ prefix }} account`,
      why: gt`Its tickets never run on another account`,
    })),
    {
      id: "chrome",
      when: gt`Session uses Chrome`,
      runOn:
        openLogins.length > 0
          ? gt`${{ accounts: [main?.label ?? "Main", ...openLogins.map((account) => account.label)].join(", ") }}, most room first`
          : gt`${{ account: main?.label ?? "Main" }} (signed in)`,
      why:
        openLogins.length > 0
          ? gt`A chat stays on the one it started on`
          : gt`Chrome works only on the signed-in account`,
    },
    {
      id: "pinned",
      when: gt`Pinned by you`,
      runOn: gt`The pinned account`,
      why: gt`Moves only when it is out of usage`,
    },
    {
      id: "else",
      when: gt`Anything else`,
      runOn: gt`Most headroom of ${{ accounts: labels(open) }}`,
      why: gt`Moves at ${{ switchAt: percent(list.switchAt) }}% · new session at ${{ rollover: percent(list.rolloverAt) }}% context`,
    },
  ];
  return (
    <section className="flex flex-col gap-2 pt-4">
      <HarnessSectionHeader
        title={gt`Which account runs what`}
        note={gt`first matching rule wins`}
      />
      <HarnessBorderedList className="@container">
        <div className="hidden h-7.5 shrink-0 items-center gap-2.5 border-b border-border text-2xs/3.5 font-medium text-label-secondary @3xl:flex">
          <span className="w-5 shrink-0">#</span>
          <span className="grow">
            <T>When</T>
          </span>
          <span className="w-55 shrink-0">
            <T>Run on</T>
          </span>
          <span className="w-65 shrink-0">
            <T>Why</T>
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
            <span className="w-full shrink-0 ps-7.5 text-label-secondary @3xl:w-65 @3xl:ps-0">
              {row.why}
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
  // Its chats stop there until the owner acts; none of them moves.
  const signedOut = trouble?.standing === "signedOut";
  const reset = signedOut ? null : trouble?.account.meter.fiveHour;
  const title =
    trouble === null
      ? gt`Every account has room`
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
      ? gt`resets ${{ time: resetLabel(reset.resetsAt, nowSeconds, timestampFormat, locale) }}`
      : null,
    next && !signedOut
      ? gt`moves to ${{ account: next.label }} at ${{ share: percent(list.switchAt) }}%`
      : null,
    ...reservedPrefixes(list.accounts).map(
      (prefix) =>
        gt`${{ prefix }} stays on ${{ account: labels(list.accounts.filter((account) => account.reservedFor === prefix)) }}`,
    ),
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
  switch (after) {
    case "goOn":
      return (
        <T>
          Its sign-in on this Mac is removed. Its chats go on with another account and its Chrome.
        </T>
      );
    case "goToOpen":
      return gt`Its sign-in on this Mac is removed. ${{ prefix }} tickets go on with Main and the other open accounts, and their Chrome.`;
    case "chromeWaits":
      return gt`Its sign-in on this Mac is removed. ${{ prefix }} chats that need Chrome do not run until another ${{ prefix }} login is signed in, the others go on.`;
    case "wait":
      return gt`Its sign-in on this Mac is removed. ${{ prefix }} tickets do not run until another ${{ prefix }} login is signed in.`;
  }
}

export function AccountsBody(props: {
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
      subtitle={
        list ? gt`${{ count: list.accounts.length }} Claude subscriptions on this Mac` : undefined
      }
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
                  switchAt={ready.switchAt}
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
            </div>
            <RoutingRules list={ready} />
          </>
        )}
      </AccountsBody>
      <AddAccountDialog
        open={adding && add !== null}
        onOpenChange={setAdding}
        switchAt={list?.switchAt ?? 0.98}
      />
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
