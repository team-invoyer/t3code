import { canConfirm, isLogin, replacedEmail } from "@t3tools/client-runtime/harness/accounts";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import type { HarnessAccountView } from "@t3tools/contracts/harnessAccounts";
import { isPageOf } from "@t3tools/shared/url";
import { T, useGT, Var } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings } from "~/hooks/useSettings";
import { formatShortTimestamp } from "~/timestampFormat";

import { useOtherComputer } from "../computers";
import { NamedText } from "../NamedText";
import type { HarnessLoginsClient } from "./harnessAccountsClient";

/** Offered to copy, never as a link: a link opens in the default Chrome profile, not this one. */
const CLAUDE_EXTENSION_URL =
  "https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn";

export const isRunning = (state: ProviderAuthState) =>
  state.phase === "starting" || state.phase === "waiting" || state.phase === "verifying";

export const textOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function CopyLink({ url }: { readonly url: string }) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ onError: () => setFailed(true) });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Input
          readOnly
          size="compact"
          font="mono"
          className="grow"
          aria-label={gt`Link to copy`}
          value={url}
          onFocus={(event) => event.target.select()}
        />
        <Button
          size="xs-pill"
          variant="outline"
          onClick={() => {
            setFailed(false);
            copyToClipboard(url, undefined);
          }}
        >
          {isCopied ? <T>Copied</T> : <T>Copy link</T>}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-destructive">
          <T>Could not copy it. Select the link and copy it yourself.</T>
        </p>
      ) : null}
    </div>
  );
}

/** An address that the account's computer gave for the sign-in, and that is not that service's. */
export const ForeignPage = ({ url }: { readonly url: string }) => (
  <p className="wrap-anywhere text-label-primary">
    <NamedText text={url} />
  </p>
);

function CodeForm(props: {
  readonly disabled: boolean;
  readonly onSend: (code: string) => Promise<boolean>;
}) {
  const [code, setCode] = useState("");
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (props.disabled || code.trim() === "") return;
        void props.onSend(code.trim()).then((sent) => sent && setCode(""));
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="text-label-primary">
          <T>Code from claude.ai</T>
        </span>
        <Input
          size="compact"
          font="mono"
          type="password"
          autoComplete="off"
          maxLength={16_384}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="xs-pill"
        variant="outline"
        className="self-end"
        disabled={props.disabled || code.trim() === ""}
      >
        <T>Send code</T>
      </Button>
    </form>
  );
}

function ChromeSteps({ email }: { readonly email: string }) {
  return (
    <ol className="flex list-decimal flex-col gap-2 ps-4 text-label-primary">
      <li>
        <T>Make a Chrome profile for this account, if it has none yet.</T>
      </li>
      <li>
        <div className="flex flex-col gap-1">
          <ExtensionLine email={email} />
          <CopyLink url={CLAUDE_EXTENSION_URL} />
        </div>
      </li>
      <li>
        <T>
          Load the extension “Resolver Credentials” there too, the way you did in your first Chrome
          profile. The live view and 1Password need it.
        </T>
      </li>
    </ol>
  );
}

function ExtensionLine({ email }: { readonly email: string }) {
  const gt = useGT();
  return (
    <p className="wrap-anywhere">
      {gt`Add the Claude extension there and sign it in as ${{ email }}.`}
    </p>
  );
}

interface LoginStepsProps {
  readonly account: HarnessAccountView;
  readonly logins: HarnessLoginsClient;
  readonly onClose: () => void;
}

/**
 * Signs a login in and asks the owner whether it is the right account. Which step shows follows
 * from the server's sign-in state and the account itself, so closing the dialog halfway and
 * opening it again lands in the same place.
 */
function Steps(props: LoginStepsProps & { readonly onReadAgain: () => void }) {
  const gt = useGT();
  const computer = useOtherComputer()?.name;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { logins, onClose } = props;
  const { id, label } = props.account;
  const [auth, setAuth] = useState<ProviderAuthState | null>(null);
  /** The account as the server has it since the sign-in last came to rest; null until it told. */
  const [settled, setSettled] = useState<{ readonly account: HarnessAccountView | null } | null>(
    null,
  );
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const [flowSeen, setFlowSeen] = useState<string | null>(null);
  const [somebodyElse, setSomebodyElse] = useState(false);
  const [askAgain, setAskAgain] = useState(false);
  const [confirmedAs, setConfirmedAs] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { watch, fetchList } = logins;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the server's sign-in state, an external system, while the dialog is open.
  useEffect(() => {
    let moment = "";
    const stop = watch(
      id,
      (state) => {
        setAuth(state);
        // The server repeats a state after a reconnect; only a new one moves the steps.
        const next = `${state.phase}:${state.flowId ?? ""}`;
        if (next === moment) return;
        moment = next;
        setSettled(null);
        setError(null);
        if (isRunning(state)) {
          setFlowSeen(state.flowId);
          setSomebodyElse(false);
          setAskAgain(false);
          return;
        }
        fetchList().then(
          (accounts) => {
            if (moment !== next) return;
            setSettled({ account: accounts.find((account) => account.id === id) ?? null });
          },
          (cause: unknown) => {
            if (moment === next) setUnreadable(textOf(cause));
          },
        );
      },
      setUnreadable,
    );
    return () => {
      moment = "closed";
      stop();
    };
  }, [watch, fetchList, id]);

  /** Runs one request at a time; resolves true once the server took it. */
  const run = async (request: Promise<void>, onDone?: () => void) => {
    setBusy(true);
    setError(null);
    const done = await request.then(
      () => {
        onDone?.();
        return true;
      },
      (cause: unknown) => {
        setError(textOf(cause));
        return false;
      },
    );
    setBusy(false);
    return done;
  };

  /** A refusal can mean that somebody else is signed in now, so it asks again about them. */
  const confirm = (email: string) =>
    logins.confirm(id, email).catch(async (refusal: unknown) => {
      const accounts = await fetchList().catch(() => null);
      if (accounts !== null) {
        setSettled({ account: accounts.find((account) => account.id === id) ?? null });
        setAskAgain(true);
      }
      throw refusal;
    });

  const account = settled?.account ?? null;
  const email = account?.signedInAs ?? null;
  const endedHere = auth !== null && auth.flowId !== null && auth.flowId === flowSeen;
  const justSignedIn =
    auth?.phase === "succeeded" && (endedHere || account?.meter.status === "needsSignIn");
  const toConfirm =
    account !== null &&
    email !== null &&
    !somebodyElse &&
    (canConfirm(account) || justSignedIn || askAgain);
  const flowId = auth !== null && isRunning(auth) ? auth.flowId : null;
  const interaction = auth?.interaction?.type === "browser" ? auth.interaction : null;

  let body: ReactNode;
  let actions: ReactNode = (
    <Button size="xs-pill" variant="outline" onClick={onClose}>
      <T>Close</T>
    </Button>
  );
  if (confirmedAs !== null) {
    body = (
      <>
        <p className="font-semibold text-label-primary">
          {gt`${{ account: label }} is signed in. Now set up its Chrome:`}
        </p>
        <ChromeSteps email={confirmedAs} />
      </>
    );
    actions = (
      <DialogAction size="xs-pill" onClick={onClose}>
        <T>Done</T>
      </DialogAction>
    );
  } else if (unreadable !== null) {
    body = (
      <p role="alert" className="text-destructive">
        {unreadable}
      </p>
    );
    actions = (
      <>
        {actions}
        <DialogAction size="xs-pill" onClick={props.onReadAgain}>
          <T>Try again</T>
        </DialogAction>
      </>
    );
  } else if (auth !== null && isRunning(auth) && flowId === null) {
    body = (
      <p role="status" className="text-label-primary">
        <T>This account is being signed in on another device. Finish it there.</T>
      </p>
    );
  } else if (auth !== null && flowId !== null) {
    body =
      auth.phase === "waiting" && interaction !== null && !isPageOf("claude", interaction.url) ? (
        <ForeignPage url={interaction.url} />
      ) : auth.phase === "waiting" && interaction !== null ? (
        <>
          <p className="font-semibold text-label-primary">
            <T>Paste this link into the Chrome window of this account.</T>
          </p>
          <CopyLink url={interaction.url} />
          {interaction.acceptsCallback === true ? (
            <CodeForm disabled={busy} onSend={(code) => run(logins.complete(id, flowId, code))} />
          ) : null}
          <p role="status" className="text-label-secondary">
            {auth.expiresAt === null
              ? gt`Waiting for the sign-in in Chrome.`
              : gt`Waiting for the sign-in in Chrome. The link works until ${{ time: formatShortTimestamp(auth.expiresAt, timestampFormat) }}.`}
          </p>
        </>
      ) : (
        <p role="status" className="text-label-primary">
          {auth.phase === "verifying" ? gt`Checking who signed in…` : gt`Getting the link…`}
        </p>
      );
    actions = (
      <Button
        size="xs-pill"
        variant="outline"
        disabled={busy}
        onClick={() => void run(logins.cancel(id, flowId))}
      >
        <T>Cancel sign-in</T>
      </Button>
    );
  } else if (settled === null) {
    body = (
      <p role="status" className="text-label-primary">
        {auth?.phase === "succeeded" ? gt`Checking who signed in…` : gt`One moment…`}
      </p>
    );
  } else if (account === null) {
    body = (
      <p role="alert" className="text-destructive">
        <T>This account was removed.</T>
      </p>
    );
  } else if (toConfirm) {
    const before = replacedEmail(account);
    body = (
      <>
        <p className="font-semibold wrap-anywhere text-label-primary">
          {gt`Signed in as ${{ email }}. Use this account?`}
        </p>
        {before !== null ? (
          <p className="wrap-anywhere text-label-secondary">
            {gt`Until now it was ${{ email: before }}.`}
          </p>
        ) : null}
      </>
    );
    actions = (
      <>
        <Button
          size="xs-pill"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setError(null);
            setSomebodyElse(true);
          }}
        >
          {askAgain ? <T>Sign in again</T> : <T>Sign in as somebody else</T>}
        </Button>
        <DialogAction
          size="xs-pill"
          disabled={busy}
          onClick={() => void run(confirm(email), () => setConfirmedAs(email))}
        >
          <T>Use it</T>
        </DialogAction>
      </>
    );
  } else {
    body = (
      <>
        {auth?.phase === "failed" && auth.message !== null ? (
          <p role="alert" className="text-destructive">
            {auth.message}
          </p>
        ) : null}
        {auth?.phase === "cancelled" && endedHere ? (
          <p role="status" className="text-label-secondary">
            <T>Sign-in cancelled.</T>
          </p>
        ) : null}
        {auth?.phase === "succeeded" && endedHere && email === null ? (
          <p role="alert" className="text-destructive">
            <T>Claude Code does not say who signed in.</T>
          </p>
        ) : null}
        {account.identity !== null ? (
          <p className="font-semibold text-label-primary">
            <T>Chats running on this account stop. Write in them to go on.</T>
          </p>
        ) : null}
        <p className="text-label-primary">
          <T>
            Open the Chrome window of this account, then press Sign in. No window yet? Add a profile
            in Chrome first.
          </T>
        </p>
      </>
    );
    actions = (
      <>
        {actions}
        <DialogAction size="xs-pill" disabled={busy} onClick={() => void run(logins.start(id))}>
          <T>Sign in</T>
        </DialogAction>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Sign in ${{ account: label }}`}</DialogTitle>
        {computer === undefined ? null : (
          <DialogDescription>
            <T>
              Its sign-in stays on <Var>{computer}</Var>.
            </T>
          </DialogDescription>
        )}
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-3 text-xs">
          {body}
          {error !== null ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      {/* A double click would also press the button the next step puts in the same place. */}
      <DialogFooter
        onClickCapture={(event) => {
          if (event.detail > 1) event.stopPropagation();
        }}
      >
        {actions}
      </DialogFooter>
    </>
  );
}

export function LoginSteps(props: LoginStepsProps) {
  const [round, setRound] = useState(0);
  return <Steps key={round} {...props} onReadAgain={() => setRound(round + 1)} />;
}

/** "Sign in" and "Confirm" on a login's card. */
export function LoginDialog(props: {
  readonly account: HarnessAccountView | null;
  readonly logins: HarnessLoginsClient | null;
  readonly onClose: () => void;
}) {
  const { account, logins, onClose } = props;
  const shown = account !== null && logins !== null && isLogin(account);
  return (
    // A click beside it must not close it: the owner comes back to it from the Chrome window.
    <Dialog open={shown} disablePointerDismissal onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-125">
        {shown ? (
          <LoginSteps key={account.id} account={account} logins={logins} onClose={onClose} />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
