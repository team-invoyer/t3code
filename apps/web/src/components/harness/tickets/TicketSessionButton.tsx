import { useAtomSubscribe, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { TicketHome } from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { waitsElsewhere } from "@t3tools/contracts/harnessSessions";
import type { HarnessTicketCoordinator } from "@t3tools/contracts/harnessTools";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { toastManager } from "../../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { useChosenComputerId, useSeveralComputers } from "../computers";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { useChatStep } from "../steps/nextSteps";
import { useStableCallback } from "~/hooks/useStableCallback";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { useHarnessSource, type HarnessSource } from "../tools/harnessSource";
import { StartOnComputer } from "./StartOnComputer";
import { everyOpenTicketsSignal } from "./ticketsQuery";

export interface TicketCoordinators {
  readonly coordinatorOf: (code: string) => HarnessTicketCoordinator | null;
  /** Reads them again, e.g. after a Start or Continue. */
  readonly refresh: () => void;
}

/**
 * Each ticket's open coordinator, read on mount, on window focus, after an action, when a computer
 * connects and when a ticket's coordinator starts or is archived; never polled.
 */
export function useTicketCoordinators(): TicketCoordinators {
  const source = useHarnessSource();
  const [rows, setRows] = useState<ReadonlyArray<HarnessTicketCoordinator>>([]);
  const latest = useRef(0);
  const read = useStableCallback((from: HarnessSource) => {
    const request = (latest.current += 1);
    from.coordinators().then(
      (next) => {
        if (request === latest.current) setRows(next);
      },
      // The last answer stays; Start/Continue works the same either way.
      () => {},
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the server's coordinators, an external system, now and whenever the window regains focus
  useEffect(() => {
    read(source);
    const onFocus = () => read(source);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [read, source]);
  useAtomSubscribe(everyOpenTicketsSignal, () => read(source));
  useAtomSubscribe(source.connectionsAtom, () => read(source));
  return {
    coordinatorOf: (code) => rows.find((row) => row.code === code) ?? null,
    refresh: () => read(source),
  };
}

interface TicketSessionButtonProps {
  readonly code: string;
  readonly coordinator: HarnessTicketCoordinator | null;
  readonly onDone: () => void;
  readonly tone?: "primary" | "outline" | undefined;
  /** Nothing is left to do in the ticket: its chat can be opened, and is no main button. */
  readonly finished: boolean;
}

/** Start or Continue a ticket, or open it on the computer it runs on. */
export function TicketSessionButton(props: TicketSessionButtonProps) {
  return useSeveralComputers() ? (
    <SessionButtonOverComputers key={props.code} {...props} />
  ) : (
    <OneComputerSessionButton {...props} />
  );
}

const NO_HOME = Atom.make((): TicketHome => ({ kind: "none" }));

/** Where a ticket's chat is over several computers. With one the app's own list knows it. */
export function useTicketHome(code: string): TicketHome | null {
  const source = useHarnessSource();
  return useAtomValue(useSeveralComputers() ? source.ticketHomeAtom(code) : NO_HOME);
}

/** With several computers the names need room; the rows of a list stay in line either way. */
export const useSessionButtonColumn = (): string | false => useSeveralComputers() && "w-32 xl:w-44";

/** The chat goes on by itself, so its button only opens it and is no main one. */
const useWaitsElsewhere = (
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): boolean =>
  waitsElsewhere(
    useChatStep(
      environmentId === null || threadId === null ? null : scopeThreadRef(environmentId, threadId),
    )?.step,
  );

/** Opens a ticket's chat where it is: "Continue" on this computer, else "Open on Mac B". */
export function OpenTicketButton({
  code,
  home: { computer, threadId },
  tone = "primary",
  finished = false,
}: {
  readonly code: string;
  readonly home: Extract<TicketHome, { kind: "on" }>;
  readonly tone?: "primary" | "outline" | undefined;
  readonly finished?: boolean;
}) {
  const gt = useGT();
  const source = useHarnessSource();
  const here = usePrimaryEnvironmentId();
  const opensOnly = useWaitsElsewhere(computer.environmentId, threadId) || finished;
  const label =
    computer.environmentId !== here
      ? gt`Open on ${{ computer: computer.name }}`
      : opensOnly
        ? gt`Open chat`
        : gt`Continue`;
  const button = (
    <HarnessPillButton
      tone={opensOnly ? "outline" : tone}
      className="max-w-full"
      aria-label={gt`${{ action: label }} ${{ code }}`}
      data-harness-session-button={code}
      onClick={() => source.openSession(threadId, computer.environmentId)}
    >
      <span className="truncate">{label}</span>
    </HarnessPillButton>
  );
  return computer.connected ? (
    button
  ) : (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup>
        {gt`Last seen on ${{ computer: computer.name }}, which is not connected.`}
      </TooltipPopup>
    </Tooltip>
  );
}

/** Only one computer may hold a ticket, so its open chat is opened and never started twice. */
function SessionButtonOverComputers({ code, onDone, tone, finished }: TicketSessionButtonProps) {
  const gt = useGT();
  const home = useAtomValue(useHarnessSource().ticketHomeAtom(code));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (home?.kind === "on") {
    return <OpenTicketButton code={code} home={home} tone={tone} finished={finished} />;
  }
  return (
    <>
      <HarnessPillButton
        tone={finished ? "outline" : (tone ?? "outline")}
        disabled={home === null}
        aria-busy={home === null}
        aria-label={gt`${{ action: gt`Start` }} ${{ code }}`}
        data-harness-session-button={code}
        onClick={() => setOpen(true)}
      >
        {gt`Start`}
      </HarnessPillButton>
      {/* Closed while it starts, the dialog could not say that nothing started. */}
      <Dialog open={open} onOpenChange={(next) => (next || !busy) && setOpen(next)}>
        <DialogPopup className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{gt`Where should ${{ code }} run?`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <StartOnComputer
              code={code}
              onBusyChange={setBusy}
              onStarted={() => {
                setOpen(false);
                onDone();
              }}
            />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

/** Start and Continue both reopen the ticket's open coordinator or start one, then open it. */
function OneComputerSessionButton(props: TicketSessionButtonProps) {
  const gt = useGT();
  const source = useHarnessSource();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const chatId = (props.coordinator?.threadId ?? null) as ThreadId | null;
  const opensOnly = useWaitsElsewhere(useChosenComputerId(), chatId) || props.finished;
  const run = () => {
    if (opensOnly && chatId !== null) return source.openSession(chatId);
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    const settle = () => {
      inFlight.current = false;
      setPending(false);
      props.onDone();
    };
    source.continueSession(props.code).then(
      ({ threadId }) => {
        settle();
        source.openSession(threadId);
      },
      (error: unknown) => {
        settle();
        toastManager.add({
          type: "error",
          title: gt`Could not open ${{ code: props.code }}`,
          description: error instanceof Error ? error.message : String(error),
        });
      },
    );
  };
  const label = props.coordinator === null ? gt`Start` : opensOnly ? gt`Open chat` : gt`Continue`;
  return (
    <HarnessPillButton
      tone={
        opensOnly ? "outline" : (props.tone ?? (props.coordinator === null ? "outline" : "primary"))
      }
      disabled={pending}
      aria-busy={pending}
      aria-label={gt`${{ action: label }} ${{ code: props.code }}`}
      data-harness-session-button={props.code}
      onClick={run}
    >
      {pending ? gt`Opening…` : label}
    </HarnessPillButton>
  );
}
