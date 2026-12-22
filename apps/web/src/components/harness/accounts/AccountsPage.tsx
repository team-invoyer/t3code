import type { HarnessAccountList, HarnessAccountView } from "@t3tools/contracts/harnessAccounts";
import { T, useGT, useLocale } from "gt-react";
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

import {
  accountInTrouble,
  accountStanding,
  initialOf,
  percent,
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

function AccountCard(props: {
  readonly account: HarnessAccountView;
  readonly accounts: ReadonlyArray<HarnessAccountView>;
  readonly switchAt: number;
  readonly nowSeconds: number;
  readonly onRemove: () => void;
  readonly onIdentity: () => void;
  readonly onSignedIn: (() => void) | null;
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
  const signsInAs = account.identity?.email ?? account.identity?.organizationId ?? null;
  return (
    <div
      className="flex grow basis-0 flex-col gap-2 rounded-harness-card border border-border p-3"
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
          <p className="truncate text-harness-nav font-semibold text-label-primary">
            {account.label}
          </p>
          <p className="truncate text-2xs/3.5 text-label-secondary">
            {account.kind === "signedIn"
              ? signsInAs
                ? gt`Signed in as ${{ who: signsInAs }} · Chrome`
                : gt`Signed in on this Mac · Chrome`
              : signsInAs
                ? gt`Token in Keychain · ${{ who: signsInAs }}`
                : gt`Token in Keychain`}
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
      <div className="flex items-center gap-2 border-t border-border pt-2">
        <p className="grow text-label-secondary">
          {account.reservedFor !== null ? (
            <span className="font-mono">{ticketPattern(account.reservedFor)}</span>
          ) : (
            gt`moves at ${{ share: percent(props.switchAt) }}%`
          )}
        </p>
        {account.meter.status === "needsSignIn" && props.onSignedIn !== null ? (
          <Button size="xs" variant="outline" data-signed-in-again onClick={props.onSignedIn}>
            <T>Signed in again</T>
          </Button>
        ) : null}
        {account.kind === "token" ? (
          <>
            <Button size="xs" variant="ghost" onClick={props.onIdentity}>
              <T>Signs in as…</T>
            </Button>
            <Button size="xs" variant="ghost-destructive" onClick={props.onRemove}>
              <T>Remove</T>
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function RoutingRules({ list }: { list: HarnessAccountList }) {
  const gt = useGT();
  const reserved = list.accounts.filter(
    (account) => account.kind === "token" && account.reservedFor !== null,
  );
  const signedIn = list.accounts.find((account) => account.kind === "signedIn");
  const open = list.accounts.filter((account) => account.reservedFor === null);
  const rows: Array<{ id: string; when: ReactNode; runOn: string; why: string }> = [
    ...reserved.map((account) => ({
      id: `reserved-${account.id}`,
      when: (
        <span className="flex items-center gap-1.5">
          <T>Ticket is</T>
          <span className="rounded-sm bg-secondary px-1.5 font-mono text-2xs/4 text-label-primary">
            {ticketPattern(account.reservedFor ?? "")}
          </span>
        </span>
      ),
      runOn: gt`${{ account: account.label }} only, never others`,
      why: gt`Its tickets never run on another account`,
    })),
    {
      id: "chrome",
      when: gt`Session uses Chrome`,
      runOn: gt`${{ account: signedIn?.label ?? "Main" }} (signed in)`,
      why: gt`Chrome works only on the signed-in account`,
    },
    {
      id: "pinned",
      when: gt`Pinned by you`,
      runOn: gt`The pinned account`,
      why: gt`Waits instead of moving when it runs dry`,
    },
    {
      id: "else",
      when: gt`Anything else`,
      runOn: gt`Most headroom of ${{ accounts: open.map((account) => account.label).join(", ") }}`,
      why: gt`Moves at ${{ switchAt: percent(list.switchAt) }}% · new session at ${{ rollover: percent(list.rolloverAt) }}% context`,
    },
  ];
  return (
    <section className="flex flex-col gap-2 pt-4">
      <HarnessSectionHeader
        title={gt`Which account runs what`}
        note={gt`first matching rule wins`}
      />
      <HarnessBorderedList>
        <div className="flex h-7.5 shrink-0 items-center gap-2.5 border-b border-border text-2xs/3.5 font-medium text-label-secondary">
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
          <HarnessListRow key={row.id}>
            <span className="w-5 shrink-0 font-mono text-2xs/3.5 text-label-tertiary">
              {index + 1}
            </span>
            <span className="grow text-label-primary">{row.when}</span>
            <span className="w-55 shrink-0 font-semibold text-label-primary">{row.runOn}</span>
            <span className="w-65 shrink-0 text-label-secondary">{row.why}</span>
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
  const reset = trouble?.account.meter.fiveHour;
  const title =
    trouble === null
      ? gt`Every account has room`
      : trouble.standing === "near"
        ? gt`${{ account: trouble.account.label }} is near its limit`
        : trouble.standing === "dry"
          ? gt`${{ account: trouble.account.label }} is out of usage`
          : gt`${{ account: trouble.account.label }} needs a new token`;
  const notes = [
    reset && reset.resetsAt > nowSeconds
      ? gt`resets ${{ time: resetLabel(reset.resetsAt, nowSeconds, timestampFormat, locale) }}`
      : null,
    next ? gt`moves to ${{ account: next.label }} at ${{ share: percent(list.switchAt) }}%` : null,
    ...list.accounts
      .filter((account) => account.reservedFor !== null)
      .map(
        (account) =>
          gt`${{ prefix: account.reservedFor ?? "" }} stays on ${{ account: account.label }}`,
      ),
  ].filter((note): note is string => note !== null);
  return (
    <div className="flex items-baseline gap-2.5 pb-3.5">
      <p className="text-lg/6 font-semibold text-label-primary">{title}</p>
      <p className="text-label-secondary">{notes.join(" · ")}</p>
    </div>
  );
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
  const [identityOf, setIdentityOf] = useState<HarnessAccountView | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const list = client.accounts.kind === "ready" ? client.accounts.value : null;

  const remove = async (account: HarnessAccountView) => {
    setRemoveError(null);
    try {
      await client.remove(account.id);
      setRemoving(null);
    } catch (cause) {
      setRemoveError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const { markSignedIn } = client;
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
        <Button size="xs-pill" disabled={list === null} onClick={() => setAdding(true)}>
          <T>Add account</T>
        </Button>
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
            <div className="flex gap-3">
              {ready.accounts.map((account) => (
                <AccountCard
                  key={account.id}
                  account={account}
                  accounts={ready.accounts}
                  switchAt={ready.switchAt}
                  nowSeconds={nowSeconds}
                  onRemove={() => setRemoving(account)}
                  onIdentity={() => setIdentityOf(account)}
                  onSignedIn={markSignedIn === null ? null : () => void signedIn(account)}
                />
              ))}
            </div>
            <RoutingRules list={ready} />
          </>
        )}
      </AccountsBody>
      <AddAccountDialog open={adding} onOpenChange={setAdding} switchAt={list?.switchAt ?? 0.98} />
      <IdentityDialog account={identityOf} onClose={() => setIdentityOf(null)} />
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ account: removing?.label ?? "" }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Its token is deleted from Keychain. Sessions on it move to another account; a
                session pinned to it waits.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {removeError ? (
            <p role="alert" className="px-6 text-destructive">
              {removeError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" onClick={() => removing && void remove(removing)}>
              <T>Remove account</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </HarnessPage>
  );
}
