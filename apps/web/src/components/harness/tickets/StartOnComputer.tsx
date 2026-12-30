import { useAtomValue } from "@effect/atom-react";
import {
  type Computer,
  type StartChoice,
  startPlan,
} from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";

import { useComputers } from "../computers";
import { HarnessSourceError, useHarnessSource } from "../tools/harnessSource";

/** Why the owner decides: this computer can't be asked whether it has the ticket. */
export function useMayHaveItText(): (computer: Computer) => string {
  const gt = useGT();
  return ({ name, connected }) =>
    connected
      ? gt`${{ computer: name }} did not answer and may already have this ticket.`
      : gt`${{ computer: name }} is not connected and may already have this ticket.`;
}

/**
 * The owner picks the computer a ticket runs on, and starts it there once. Mount it with a `key`
 * of the ticket: while it is on screen it asks every computer for the folder.
 */
export function StartOnComputer({
  code,
  onBusyChange,
  onStarted,
}: {
  readonly code: string;
  readonly onBusyChange?: (busy: boolean) => void;
  readonly onStarted?: () => void;
}) {
  const gt = useGT();
  const mayHaveItText = useMayHaveItText();
  const source = useHarnessSource();
  const computers = useComputers();
  const home = useAtomValue(source.ticketHomeAtom(code));
  const choices = useAtomValue(source.startChoicesAtom(code));
  const lastUsed = useClientSettings((settings) => settings.lastSessionEnvironmentId);
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const [unanswered, setUnanswered] = useState<Computer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Two clicks can arrive before the button is drawn disabled.
  const inFlight = useRef(false);

  if (home?.kind === "on") {
    const { computer, threadId } = home;
    return (
      <div className="flex items-center gap-2 text-xs">
        <p className="grow text-label-secondary">
          {computer.connected
            ? gt`This ticket is open on ${{ computer: computer.name }}.`
            : gt`Last seen on ${{ computer: computer.name }}, which is not connected.`}
        </p>
        <Button
          size="sm"
          onClick={() => {
            onStarted?.();
            source.openSession(threadId, computer.environmentId);
          }}
        >
          {gt`Open on ${{ computer: computer.name }}`}
        </Button>
      </div>
    );
  }

  const { on, mayHaveIt, may } = startPlan({ home, choices, picked, lastUsed, unanswered });

  const start = () => {
    if (on === null || inFlight.current) return;
    const { environmentId } = on;
    const setWorking = (working: boolean) => {
      inFlight.current = working;
      setBusy(working);
      onBusyChange?.(working);
    };
    setWorking(true);
    setError(null);
    source.continueSession(code, environmentId).then(
      ({ threadId }) => {
        void updateClientSettings({ lastSessionEnvironmentId: environmentId });
        onBusyChange?.(false);
        onStarted?.();
        source.openSession(threadId, environmentId);
      },
      (failure: unknown) => {
        setWorking(false);
        setError(failure instanceof Error ? failure.message : String(failure));
        if (failure instanceof HarnessSourceError && failure.reason === "no-answer") {
          setUnanswered(on);
        }
      },
    );
  };

  return (
    <div className="flex flex-col gap-2.5 text-xs">
      <RadioGroup
        aria-label={gt`Computer`}
        value={on?.environmentId ?? null}
        disabled={busy}
        onValueChange={(next) => setPicked(next as EnvironmentId)}
      >
        <div className="rounded-harness-card border border-border px-3">
          {computers.map((computer) => (
            <ComputerRow
              key={computer.environmentId}
              computer={computer}
              choice={
                choices?.find(
                  (choice) => choice.computer.environmentId === computer.environmentId,
                ) ?? null
              }
            />
          ))}
        </div>
      </RadioGroup>
      {mayHaveIt.length === 0 ? null : (
        <div className="flex items-center gap-2 rounded-md bg-warning-subtle px-2 py-1.5 text-warning">
          <div className="flex grow flex-col gap-0.5" role="status">
            {mayHaveIt.map((computer) => (
              <p key={computer.environmentId}>{mayHaveItText(computer)}</p>
            ))}
          </div>
          <Button size="xs" variant="outline" disabled={busy || may !== "anyway"} onClick={start}>
            {gt`Start here anyway`}
          </Button>
        </div>
      )}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <p className="grow text-label-secondary">
          {home === null ? gt`Looking for this ticket…` : null}
        </p>
        <Button size="sm" disabled={busy || may !== "start"} onClick={start}>
          {busy ? gt`Opening…` : gt({ context: "verb, starts a session" })`Start`}
        </Button>
      </div>
    </div>
  );
}

function ComputerRow({
  computer,
  choice,
}: {
  readonly computer: Computer;
  /** Null while it is asked. */
  readonly choice: StartChoice | null;
}) {
  const gt = useGT();
  const usable = computer.connected && choice?.kind === "ready";
  const status = () => {
    if (!computer.connected) return gt`Not connected`;
    switch (choice?.kind) {
      case undefined:
        return gt`Checking…`;
      case "ready":
        return choice.folder;
      case "noFolder":
        return gt`No folder for this project`;
      case "notConnected":
        return gt`Not connected`;
      case "failed":
        return choice.detail;
    }
  };
  return (
    <label
      className={cn(
        "flex min-h-9 items-center gap-2.5 border-b border-border py-1.5 last:border-b-0",
        usable ? "cursor-pointer" : "text-label-tertiary",
      )}
    >
      <Radio value={computer.environmentId} disabled={!usable} aria-label={computer.name} />
      <span className="shrink-0 font-medium">{computer.name}</span>
      <span
        className={cn(
          "min-w-0 grow text-right wrap-break-word",
          usable ? "font-mono text-2xs text-label-secondary" : null,
        )}
      >
        {status()}
      </span>
    </label>
  );
}
