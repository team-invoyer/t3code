import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { goesOnAlone } from "@t3tools/contracts/harnessSessions";
import { useGT } from "gt-react";
import { ArchiveIcon } from "lucide-react";
import { useState } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";

import { useChatStep } from "../steps/nextSteps";
import { HarnessPillButton } from "./HarnessPillButton";

/**
 * The menu's Archive thread, which also tidies the ticket's folder. Not while the chat is at work.
 * `icon`: for the chat's title bar, which has no room for the words.
 */
export function ArchiveChatButton({
  threadRef,
  icon = false,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly icon?: boolean;
}) {
  const gt = useGT();
  const { readMenu } = useThreadActionMenu({ threadRef, projectCwd: null });
  const mayOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const atWork = goesOnAlone(useChatStep(threadRef)?.step);
  const canArchive = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell !== null && threadRuntimeCanArchive(shell.runtime),
  );
  const [busy, setBusy] = useState(false);
  const label = gt`Archive chat`;
  const button = (
    <HarnessPillButton
      className={icon ? "h-6.5 @max-xl:px-1.5" : "h-6.5 px-3"}
      aria-label={label}
      disabled={busy || !mayOperate || atWork || !canArchive}
      onClick={() => {
        const menu = readMenu();
        if (menu === null) return;
        setBusy(true);
        void menu.run("archive").finally(() => setBusy(false));
      }}
    >
      {icon ? <ArchiveIcon aria-hidden className="size-3.5" /> : label}
    </HarnessPillButton>
  );
  return icon ? (
    <SharedTooltipTrigger render={<span className="flex shrink-0" />} label={label} side="bottom">
      {button}
    </SharedTooltipTrigger>
  ) : (
    button
  );
}
