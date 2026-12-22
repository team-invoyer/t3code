import { useAtomSubscribe } from "@effect/atom-react";
import type { HarnessTicketCoordinator } from "@t3tools/contracts/harnessTools";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { toastManager } from "../../ui/toast";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { useStableCallback } from "~/hooks/useStableCallback";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { useHarnessSource, type HarnessSource } from "../tools/harnessSource";
import { openTicketsSignal } from "./ticketsQuery";

export interface TicketCoordinators {
  readonly coordinatorOf: (code: string) => HarnessTicketCoordinator | null;
  /** Reads them again, e.g. after a Start or Continue. */
  readonly refresh: () => void;
}

/**
 * Each ticket's open coordinator, read on mount, on window focus, after an action and when a
 * ticket's coordinator starts or is archived; never polled.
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
  useAtomSubscribe(openTicketsSignal(usePrimaryEnvironmentId()), () => read(source));
  return {
    coordinatorOf: (code) => rows.find((row) => row.code === code) ?? null,
    refresh: () => read(source),
  };
}

/** Start or Continue a ticket: both reopen its open coordinator or start one, then open it. */
export function TicketSessionButton(props: {
  readonly code: string;
  readonly coordinator: HarnessTicketCoordinator | null;
  readonly onDone: () => void;
  readonly tone?: "primary" | "outline";
}) {
  const gt = useGT();
  const source = useHarnessSource();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const run = () => {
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
  const label = props.coordinator === null ? gt`Start` : gt`Continue`;
  return (
    <HarnessPillButton
      tone={props.tone ?? (props.coordinator === null ? "outline" : "primary")}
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
