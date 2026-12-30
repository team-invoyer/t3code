import { useAtomValue } from "@effect/atom-react";
import { stepCopy } from "@t3tools/client-runtime/harness/step-copy";
import {
  type SessionCard,
  suggestedInTurn,
  type Suggestion,
  suggestions,
} from "@t3tools/client-runtime/harness/waiting-items";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { ListRow } from "../../components/ui/ListRow";
import { useNowMinuteMs } from "../../lib/clock";
import { cardsAtom, chatStepAtom } from "../../state/harness";
import { environmentThreadShells } from "../../state/threads";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { SuggestionCard } from "./SuggestionCard";

const NONE: ReadonlyArray<SessionCard> = [];

/** Most turns suggest nothing, and their rows never change. */
const turnCardsAtom = Atom.family((key: string) => {
  const [environmentId, threadId, runId] = JSON.parse(key) as [EnvironmentId, string, string];
  return Atom.make((get) => {
    const cards = AsyncResult.getOrElse(get(cardsAtom(environmentId)), () => []);
    const mine = suggestedInTurn(cards, threadId, runId);
    return mine.length === 0 ? NONE : mine;
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel(`mobile:harness:turn-cards:${key}`));
});

/** The sessions an agent suggested in this turn, under its answer. */
export function TurnSuggestions({
  threadRef,
  runId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: string;
}) {
  const { environmentId, threadId } = threadRef;
  const cards = useAtomValue(turnCardsAtom(JSON.stringify([environmentId, threadId, runId])));
  return cards.length === 0 ? null : <Cards environmentId={environmentId} cards={cards} />;
}

function Cards({
  environmentId,
  cards,
}: {
  readonly environmentId: EnvironmentId;
  readonly cards: ReadonlyArray<SessionCard>;
}) {
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  // In the order the agent made them.
  const shown = [
    ...suggestions([{ environmentId, computer: "", cards }], shells, useNowMinuteMs()),
  ].reverse();
  return (
    <View className="gap-2 pt-2.5">
      {shown.map((suggestion) => (
        <View key={suggestion.key} className="overflow-hidden rounded-2xl border border-border">
          {suggestion.chat === null ? (
            <SuggestionCard suggestion={suggestion} computer={null} inChat />
          ) : (
            <Started suggestion={suggestion} chat={suggestion.chat} />
          )}
        </View>
      ))}
    </View>
  );
}

/** What became of it: the way to its chat, and what that one does now. */
function Started({
  suggestion: { card },
  chat,
}: {
  readonly suggestion: Suggestion;
  readonly chat: ScopedThreadRef;
}) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenThread();
  const step = useAtomValue(chatStepAtom(threadKey(chat)));
  return (
    <ListRow
      label={card.proposal.title}
      description={[card.started?.code, step === null ? gt`Started` : stepCopy(step.step, m).title]
        .filter(Boolean)
        .join(" · ")}
      onPress={() =>
        openThread({ environmentId: String(chat.environmentId), threadId: String(chat.threadId) })
      }
    />
  );
}
