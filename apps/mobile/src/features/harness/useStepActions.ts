import { ownerText } from "@t3tools/shared/ownerText";
import {
  isLiveBroken,
  stepRequest,
  waitsForOwner,
  subSessionToOpen,
} from "@t3tools/client-runtime/harness/step-copy";
import { nextMorning, wrapUpReplyMessageId } from "@t3tools/client-runtime/harness/step-reply";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import { chatTurn, type StartTurn } from "./chatTurn";
import { useSingleTap } from "./useSingleTap";

type Send<Input> = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<unknown, unknown>>;

export interface StepButton {
  readonly label: string;
  /** The one the chat recommends. */
  readonly main: boolean;
  readonly disabled: boolean;
  /** For one that answers the chat: see `Button`. */
  readonly answers?: string;
  readonly onPress: () => void;
}

/** Up to here two answers fit a list row; longer ones are given in the chat. */
const ROW_LABELS_MAX = 24;

/**
 * What the owner can do about a chat's step, the main button last. A tap sends its label as a
 * click, which the server never takes as an approval; `Merge` only opens the sheet that asks.
 * After one worked, all stay off until the chat's next step: give the component a key that
 * changes with the step.
 */
export function useStepActions(
  {
    threadRef,
    step: chat,
    place,
  }: {
    readonly threadRef: ScopedThreadRef;
    readonly step: HarnessChatStep;
    readonly place: "chat" | "row";
  },
  from: {
    /** The chat's own computer is connected and lets this phone write. */
    readonly canWrite: boolean;
    readonly runtimeMode: RuntimeMode | null;
    readonly startTurn: StartTurn<AtomCommandResult<unknown, unknown>>;
    readonly snooze: Send<{ readonly threadId: ThreadId; readonly snoozedUntil: string }>;
    readonly unsnooze: Send<{ readonly threadId: ThreadId; readonly reason: "user" }>;
    /** Null while the chat's pull request is not known. */
    readonly seeChanges: (() => void) | null;
    /** Null without a pull request, or where this phone may not merge. */
    readonly openMerge: (() => void) | null;
    /** Sets the chat's ticket to Verified live. Null where this phone may not. */
    readonly looksRight: (() => Promise<AtomCommandResult<unknown, unknown>>) | null;
    /** Opens where the owner writes what is wrong. Null while the ticket is not known. */
    readonly sayWrong: (() => void) | null;
    readonly recordVisit: () => void;
    readonly openSubSession: (threadId: string) => void;
    readonly newId: () => string;
    readonly now: () => Date;
  },
): {
  readonly buttons: ReadonlyArray<StepButton>;
  /** What a swipe on a list row does. Null unless the chat waits on the owner. */
  readonly later: StepButton | null;
  readonly error: string | null;
} {
  const gt = useGT();
  const m = useMessages();
  const { busy, run, error } = useSingleTap({ once: true });
  const { environmentId, threadId } = threadRef;
  const { runtimeMode } = from;
  // An answer keeps its id, so one sent again after a lost connection reaches the chat once.
  const [unique] = useState(from.newId);

  const write = (
    label: string,
    main: boolean,
    work: () => Promise<AtomCommandResult<unknown, unknown>>,
  ): StepButton => ({
    label: ownerText(label),
    main,
    disabled: busy || !from.canWrite,
    onPress: () => {
      if (!from.canWrite) return;
      run(async () => {
        const result = await work();
        // An open chat records its own visits.
        if (place === "row" && result._tag === "Success") from.recordVisit();
        return result;
      });
    },
  });
  // What goes to the agent stays English, whatever the button reads.
  const reply = (label: string, main: boolean, text = label): ReadonlyArray<StepButton> =>
    runtimeMode === null
      ? []
      : [
          {
            answers: `${threadId} ${chat.since} ${label}`,
            ...write(label, main, () => {
              const id = `${unique}-${main ? "main" : "other"}`;
              return from.startTurn({
                environmentId,
                input: chatTurn({
                  threadId,
                  id,
                  messageId: wrapUpReplyMessageId(id),
                  text,
                  runtimeMode,
                }),
              });
            }),
          },
        ];
  // A broken live version is nothing to put off, whatever the chat asks about it.
  const later = isLiveBroken(chat.step)
    ? null
    : write(gt`Later`, false, () =>
        from.snooze({
          environmentId,
          input: { threadId, snoozedUntil: nextMorning(from.now()) },
        }),
      );

  const buttons = (): ReadonlyArray<StepButton> => {
    if (chat.asideUntil !== null) {
      return [
        write(gt`Bring back`, false, () =>
          from.unsnooze({ environmentId, input: { threadId, reason: "user" } }),
        ),
      ];
    }
    const { step } = chat;
    const request = stepRequest(step, m);
    if (request !== null) {
      // About the live system a list only opens, and in the chat it is `AskChat`.
      return step.kind === "none" || step.liveStopped !== undefined
        ? []
        : reply(request.label, true, request.asks);
    }
    switch (step.kind) {
      case "ask": {
        const [first, second] = step.actions;
        const fits = step.actions.join("").length <= ROW_LABELS_MAX;
        if (first === undefined || (place === "row" && !fits)) return [];
        return [...(second === undefined ? [] : reply(second, false)), ...reply(first, true)];
      }
      case "stage":
        if (step.look !== undefined) {
          const { looksRight, sayWrong } = from;
          return [
            ...(sayWrong === null
              ? []
              : [
                  {
                    label: gt`Something is wrong`,
                    main: false,
                    disabled: busy || !from.canWrite,
                    onPress: sayWrong,
                  },
                ]),
            ...(looksRight === null
              ? []
              : [
                  {
                    answers: `${threadId} looks right`,
                    ...write(gt`Looks right`, true, looksRight),
                  },
                ]),
          ];
        }
        return [
          ...(place === "row" || later === null ? [] : [later]),
          ...reply(gt`Continue`, true, "Continue"),
        ];
      case "merge":
        if (place === "row") return [];
        return [
          ...(later === null ? [] : [later]),
          ...(from.seeChanges === null
            ? []
            : [
                {
                  label: gt`See the changes`,
                  main: false,
                  disabled: false,
                  onPress: from.seeChanges,
                },
              ]),
          ...(from.openMerge === null
            ? []
            : [
                {
                  label: gt({ context: "verb, merge a pull request" })`Merge`,
                  main: true,
                  disabled: busy || !from.canWrite,
                  onPress: from.openMerge,
                },
              ]),
        ];
      default: {
        const asker = place === "row" ? null : subSessionToOpen(step, m);
        return asker === null
          ? []
          : [
              {
                label: asker.label,
                main: true,
                disabled: false,
                onPress: () => from.openSubSession(asker.threadId),
              },
            ];
      }
    }
  };
  return {
    buttons: buttons(),
    later: waitsForOwner(chat) ? later : null,
    error,
  };
}
