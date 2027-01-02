import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import { isPageOf } from "@t3tools/shared/url";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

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
import { ensureLocalApi } from "~/localApi";

import { useOtherComputer } from "../computers";
import type { HarnessOpenAiSignIn } from "./harnessAccountsClient";
import { CopyLink, ForeignPage, isRunning, textOf } from "./LoginSteps";

interface StepsProps {
  readonly signIn: HarnessOpenAiSignIn;
  /** Codex is signed in another way, and this takes its place. */
  readonly replaces: boolean;
  readonly onSignedIn: () => void;
  readonly onClose: () => void;
}

/** Follows the server's sign-in state, so closing it halfway and opening it again goes on. */
function Steps({ signIn, replaces, onSignedIn, onClose }: StepsProps) {
  const gt = useGT();
  const [auth, setAuth] = useState<ProviderAuthState | null>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  /** The sign-in this dialog has seen running; one that ended before it opened is not told. */
  const [flowSeen, setFlowSeen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onState = useEffectEvent((state: ProviderAuthState) => {
    setAuth(state);
    setUnreadable(null);
    if (isRunning(state)) setFlowSeen(state.flowId);
    if (state.phase === "succeeded") onSignedIn();
  });
  const { watch } = signIn;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the server's sign-in state, an external system, while the dialog is open.
  useEffect(() => watch((state) => onState(state), setUnreadable), [watch]);

  const run = async (request: Promise<void>) => {
    setBusy(true);
    setError(null);
    await request.catch((cause: unknown) => setError(textOf(cause)));
    setBusy(false);
  };

  const running = auth !== null && isRunning(auth);
  const flowId = running ? auth.flowId : null;
  const endedHere = auth !== null && auth.flowId !== null && auth.flowId === flowSeen;
  const interaction =
    auth?.interaction?.type === "browser" || auth?.interaction?.type === "deviceCode"
      ? auth.interaction
      : null;
  const isOpenAis = interaction !== null && isPageOf("openai", interaction.url);

  let body: ReactNode;
  let actions: ReactNode = (
    <Button size="xs-pill" variant="outline" onClick={onClose}>
      <T>Close</T>
    </Button>
  );
  if (unreadable !== null) {
    body = (
      <p role="alert" className="text-destructive">
        {unreadable}
      </p>
    );
  } else if (auth === null) {
    body = (
      <p role="status" className="text-label-primary">
        <T>One moment…</T>
      </p>
    );
  } else if (running && flowId === null) {
    body = (
      <p role="status" className="text-label-primary">
        <T>This account is being signed in on another device. Finish it there.</T>
      </p>
    );
  } else if (flowId !== null) {
    body =
      interaction === null ? (
        <p role="status" className="text-label-primary">
          <T>One moment…</T>
        </p>
      ) : !isOpenAis ? (
        <ForeignPage url={interaction.url} />
      ) : (
        <>
          {interaction.type === "deviceCode" ? (
            <>
              <p className="font-semibold text-label-primary">
                <T>Sign in on OpenAI's page and enter this code there.</T>
              </p>
              <p className="font-mono text-lg/6 text-label-primary select-all">
                {interaction.userCode}
              </p>
            </>
          ) : (
            <p className="font-semibold text-label-primary">
              <T>Sign in on OpenAI's page.</T>
            </p>
          )}
          <CopyLink url={interaction.url} />
          <p role="status" className="text-label-secondary">
            <T>Waiting for the sign-in in your browser.</T>
          </p>
        </>
      );
    actions = (
      <>
        <Button
          size="xs-pill"
          variant="outline"
          disabled={busy}
          onClick={() => void run(signIn.cancel(flowId))}
        >
          <T>Cancel sign-in</T>
        </Button>
        {interaction === null || !isOpenAis ? null : (
          <DialogAction
            size="xs-pill"
            onClick={() => void run(ensureLocalApi().shell.openExternal(interaction.url))}
          >
            <T>Open OpenAI's page</T>
          </DialogAction>
        )}
      </>
    );
  } else if (auth.phase === "succeeded" && endedHere) {
    body = (
      <p role="status" className="font-semibold text-label-primary">
        <T>Signed in</T>
      </p>
    );
    actions = (
      <DialogAction size="xs-pill" onClick={onClose}>
        <T>Done</T>
      </DialogAction>
    );
  } else {
    body = (
      <>
        {auth.phase === "failed" && auth.message !== null ? (
          <p role="alert" className="text-destructive">
            {auth.message}
          </p>
        ) : null}
        {auth.phase === "cancelled" && endedHere ? (
          <p role="status" className="text-label-secondary">
            <T>Sign-in cancelled.</T>
          </p>
        ) : null}
        <p className="text-label-primary">
          {gt`Sign in with your ChatGPT account on OpenAI's page. It opens in your browser.`}
        </p>
        {replaces ? (
          <p className="text-label-primary">
            <T>It takes the place of the sign-in Codex has now.</T>
          </p>
        ) : null}
      </>
    );
    actions = (
      <>
        {actions}
        <DialogAction size="xs-pill" disabled={busy} onClick={() => void run(signIn.start())}>
          <T>Sign in</T>
        </DialogAction>
      </>
    );
  }

  return (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-3 text-xs">
          {body}
          {error === null ? null : (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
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

export function OpenAiSignInDialog({ open, ...steps }: StepsProps & { readonly open: boolean }) {
  const gt = useGT();
  const computer = useOtherComputer()?.name;
  return (
    // A click beside it must not close it: the owner comes back to it from the browser.
    <Dialog open={open} disablePointerDismissal onOpenChange={(next) => !next && steps.onClose()}>
      <DialogPopup className="sm:max-w-125">
        <DialogHeader>
          <DialogTitle>
            <T>Sign in to OpenAI</T>
          </DialogTitle>
          {computer === undefined ? null : (
            <DialogDescription>
              {gt`Codex keeps the sign-in on ${{ computer }}, for every program there that uses it.`}
            </DialogDescription>
          )}
        </DialogHeader>
        <Steps {...steps} />
      </DialogPopup>
    </Dialog>
  );
}
