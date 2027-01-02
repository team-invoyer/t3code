import { openAiCopy, openAiStanding, resetLabel } from "@t3tools/client-runtime/harness/accounts";
import { isOutdatedServer } from "@t3tools/client-runtime/state/server";
import type { HarnessOpenAiAccount } from "@t3tools/contracts/harnessAccounts";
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
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironmentQuery, useEnvironmentQuerySelector } from "~/state/query";
import { formatShortTimestamp } from "~/timestampFormat";

import { useOtherComputer } from "../computers";
import { AccountCardFrame, WindowMeter } from "./AccountCardFrame";
import { HarnessPill } from "./HarnessParts";
import type { HarnessOpenAiClient, HarnessOpenAiSignIn } from "./harnessAccountsClient";
import { OpenAiSignInDialog } from "./OpenAiSignInDialog";

const PILL_TONES = {
  good: "success",
  warn: "warning",
  bad: "destructive",
  plain: "neutral",
} as const;

function Limits(props: { readonly account: HarnessOpenAiAccount; readonly nowSeconds: number }) {
  const gt = useGT();
  const { state, windows } = props.account;
  if (state !== "signedIn") return null;
  if (windows === null || windows.length === 0) {
    return (
      <p className="text-label-secondary">
        <T>Codex did not tell its limits.</T>
      </p>
    );
  }
  const labels = { session: gt`5 h window`, weekly: gt`This week`, monthly: gt`This month` };
  return windows.map((window) => (
    <WindowMeter
      key={window.kind}
      label={labels[window.kind]}
      window={window}
      nowSeconds={props.nowSeconds}
      warnAt={0.9}
    />
  ));
}

function SignOutDialog(props: {
  readonly open: boolean;
  readonly signOut: HarnessOpenAiSignIn["signOut"];
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const computer = useOtherComputer()?.name;
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setError(null);
    props.onClose();
  };
  const signOut = async () => {
    setError(null);
    setRunning(true);
    try {
      await props.signOut();
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    setRunning(false);
  };
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => !open && !running && close()}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Sign out of OpenAI?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {computer === undefined
              ? gt`Codex is signed out on this Mac, for every program there that uses it. Claude does the security reviews until you sign in again.`
              : gt`Codex is signed out on ${{ computer }}, for every program there that uses it. Claude does the security reviews until you sign in again.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <p role="alert" className="px-6 pb-4 text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={running} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" disabled={running} onClick={() => void signOut()}>
            {running ? <T>Signing out…</T> : <T>Sign out</T>}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** The account that reviews pull requests for security. No chat runs on it and no rule names it. */
export function OpenAiCard(props: {
  readonly openAi: HarnessOpenAiClient;
  readonly nowSeconds: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { nowSeconds } = props;
  const { account: atom, signIn } = props.openAi;
  const { data: account, error, refresh } = useEnvironmentQuery(atom);
  const outdated = useEnvironmentQuerySelector(atom, isOutdatedServer);
  const [dialog, setDialog] = useState<"signIn" | "signOut" | null>(null);
  if (outdated) return null;

  const standing =
    account === null
      ? null
      : openAiCopy(openAiStanding(account, nowSeconds), m, (resetsAt) =>
          resetLabel(
            resetsAt,
            nowSeconds,
            (iso) => formatShortTimestamp(iso, timestampFormat),
            locale,
          ),
        );
  let line: ReactNode = null;
  if (account?.state === "signedIn") {
    const who =
      account.email === null
        ? gt`Signed in with ChatGPT`
        : gt`Signed in as ${{ who: account.email }}`;
    line = account.plan === null ? who : `${who} · ${account.plan}`;
  }
  let actions: ReactNode = null;
  if (signIn !== null && account?.state === "signedIn") {
    actions = (
      <Button size="xs" variant="ghost-destructive" onClick={() => setDialog("signOut")}>
        <T>Sign out</T>
      </Button>
    );
  } else if (signIn !== null && account !== null && account.state !== "notInstalled") {
    actions = (
      <Button size="xs" variant="outline" onClick={() => setDialog("signIn")}>
        <T>Sign in</T>
      </Button>
    );
  }
  return (
    <>
      <AccountCardFrame
        id="openai"
        name="OpenAI"
        avatarClassName="bg-info-subtle text-info"
        line={line}
        pill={
          standing === null ? null : (
            <HarnessPill tone={PILL_TONES[standing.tone]}>{standing.short}</HarnessPill>
          )
        }
        // A note says already who does the reviews, or what they cost.
        runs={standing?.note ? undefined : <T>Security reviews only</T>}
        actions={actions}
      >
        {account !== null ? (
          <>
            <Limits account={account} nowSeconds={nowSeconds} />
            {standing?.note ? <p className="text-label-primary">{standing.note}</p> : null}
          </>
        ) : error !== null ? (
          <p className="text-label-primary">{error}</p>
        ) : (
          <p role="status" className="text-label-secondary">
            <T>Asking Codex…</T>
          </p>
        )}
      </AccountCardFrame>
      {signIn === null ? null : (
        <>
          <OpenAiSignInDialog
            open={dialog === "signIn"}
            signIn={signIn}
            replaces={account?.state === "otherSignIn"}
            onSignedIn={refresh}
            onClose={() => setDialog(null)}
          />
          <SignOutDialog
            open={dialog === "signOut"}
            signOut={() => signIn.signOut().finally(refresh)}
            onClose={() => setDialog(null)}
          />
        </>
      )}
    </>
  );
}
