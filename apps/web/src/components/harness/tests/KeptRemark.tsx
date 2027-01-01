import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ticketOfChat } from "@t3tools/client-runtime/harness/computers";
import { offersLook } from "@t3tools/client-runtime/harness/step-copy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessTestRow } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react";
import { use } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { cn } from "~/lib/utils";

import { HarnessPillButton } from "../session/HarnessPillButton";
import { useChatStep } from "../steps/nextSteps";
import { changeRemark, NO_QUESTION, remarkAtom, saysTooLate, tooLateAtom } from "./remarks";
import { useTestOfTicket } from "./testsData";

/** Adds it to what the owner already wrote in the chat's message box. */
export function writeIntoChat(chat: ScopedThreadRef, text: string): void {
  const store = useComposerDraftStore.getState();
  const written = store.getComposerDraft(chat)?.prompt.trimEnd() ?? "";
  store.setPrompt(chat, written === "" ? text : `${written}\n\n${text}`);
}

/**
 * What the owner wrote under "Not right" and did not send, once its question is gone: the test went
 * live, was answered elsewhere, or its chat went on. It is theirs until they send or discard it.
 * Above it why their yes could not be taken back, also when they wrote nothing.
 */
export function KeptRemark({
  environmentId,
  ticket,
  test,
  toChat,
  hasField = false,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly ticket: string;
  /** As it stands now. What was written to its open question stands in a text field there. */
  readonly test: HarnessTestRow | null;
  /** Null without a chat. */
  readonly toChat: ((text: string) => void) | null;
  /** The owner can write about it although it asks nothing. */
  readonly hasField?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const remark = remarkAtom(environmentId, ticket);
  const { asked, text } = useAtomValue(remark);
  const tooLate = tooLateAtom(environmentId, ticket);
  const late = useAtomValue(tooLate);
  const why = saysTooLate(late, test) ? (
    <p className={cn("shrink-0 text-xs text-destructive", className)} role="alert">
      {late.text}
    </p>
  ) : null;
  const isOpen =
    asked !== null && (asked === test?.question?.requestId || (hasField && asked === NO_QUESTION));
  if (text.trim() === "" || isOpen) return why;
  const drop = () => {
    changeRemark(registry, remark, { text: "", writing: false });
    registry.set(tooLate, null);
  };
  const written = (
    <section
      aria-label={gt`Written, not sent`}
      className={cn("flex shrink-0 flex-wrap items-end gap-x-4 gap-y-2", className)}
      data-harness-kept-remark={ticket}
    >
      <div className="flex min-w-0 grow basis-60 flex-col">
        <p className="text-xs text-label-secondary">{gt`Written, not sent`}</p>
        <p className="max-h-24 overflow-y-auto text-harness-nav leading-4.5 wrap-anywhere whitespace-pre-wrap text-label-primary">
          {text}
        </p>
      </div>
      <div className="ms-auto flex shrink-0 gap-2">
        <HarnessPillButton className="h-6.5 px-3" onClick={drop}>
          {gt`Discard`}
        </HarnessPillButton>
        {toChat === null ? null : (
          <HarnessPillButton
            className="h-6.5 px-3"
            onClick={() => {
              toChat(text);
              drop();
            }}
          >
            {gt`Put it in the chat`}
          </HarnessPillButton>
        )}
      </div>
    </section>
  );
  return (
    <>
      {why}
      {written}
    </>
  );
}

/** The same over the message box of the ticket's chat, while no test asks there. */
export function ChatKeptRemark({ chat }: { readonly chat: Parameters<typeof ticketOfChat>[0] }) {
  const ticket = ticketOfChat(chat);
  const at = useTestOfTicket(chat.environmentId, ticket);
  const threadRef = scopeThreadRef(chat.environmentId, chat.id);
  const next = useChatStep(threadRef);
  if (ticket === null) return null;
  return (
    <KeptRemark
      environmentId={chat.environmentId}
      ticket={ticket}
      hasField={offersLook(next)}
      // No test asks here, so no text field holds the words.
      test={at === null ? null : { ...at.test, question: null }}
      toChat={(text) => writeIntoChat(threadRef, text)}
      className="mb-2 rounded-harness-card bg-muted px-3 py-2.5"
    />
  );
}
