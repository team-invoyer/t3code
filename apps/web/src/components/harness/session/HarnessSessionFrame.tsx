import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T } from "gt-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { SessionSmokeTab } from "../smoke/SessionSmokeTab";
import "./harnessSession.css";
import { SessionHeader, type SessionTab } from "./SessionHeader";
import { SessionRail } from "./SessionRail";
import { ShippingBar } from "./ShippingBar";
import { useHarnessSession } from "./sessionData";

/**
 * Paper G4: Harness chrome around T3's thread view. `children` (the ChatView) keeps one tree
 * position whether or not the thread is a Harness session, so it never remounts.
 */
export function HarnessSessionFrame({
  threadRef,
  children,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly children: ReactNode;
}) {
  const session = useHarnessSession(threadRef);
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const [view, setView] = useState<{ key: string | null; tab: SessionTab; rail: boolean }>({
    key,
    tab: "chat",
    rail: true,
  });
  const current = view.key === key ? view : { key, tab: "chat" as const, rail: true };
  const tab = session ? current.tab : "chat";
  const railShown = session !== null && current.rail && tab !== "smoke";

  return (
    <div
      data-harness-session={session ? "" : undefined}
      data-harness-session-tab={session ? tab : undefined}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", session && "gap-2.5 p-2.5")}
    >
      {session ? (
        <SessionHeader
          session={session}
          tab={tab}
          onTabChange={(next) => setView({ ...current, tab: next })}
          railOpen={current.rail}
          onToggleRail={() => setView({ ...current, rail: !current.rail })}
        />
      ) : null}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1",
          session && "overflow-hidden rounded-xl bg-card",
        )}
      >
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", tab !== "chat" && "hidden")}>
          {session?.shipping ? <ShippingBar shipping={session.shipping} /> : null}
          {children}
        </div>
        {session && tab === "smoke" ? (
          session.smokeRun ? (
            <SessionSmokeTab run={session.smokeRun} />
          ) : (
            <p className="m-auto text-xs text-label-secondary">
              <T>No testing run for this session yet.</T>
            </p>
          )
        ) : null}
        {session && tab === "interview" ? (
          <p className="m-auto text-xs text-label-secondary" data-harness-interview="">
            <T>The interview view arrives in a later update. Questions still show in Chat.</T>
          </p>
        ) : null}
        {railShown ? <SessionRail session={session} /> : null}
      </div>
    </div>
  );
}
