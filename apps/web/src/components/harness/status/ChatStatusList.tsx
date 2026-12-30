import { useAtomValue } from "@effect/atom-react";
import {
  shownRows,
  statesCopy,
  type StatusRow,
  type TicketStatus,
} from "@t3tools/client-runtime/harness/status-list";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { ChevronUpIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { InlineButton } from "~/components/ui/button";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";

import { cardIsCrampedAtom } from "../tests/cardRoom";
import { statusOfChatAtom } from "./statusData";
import { StatusRows } from "./StatusRows";

export const FOLDED_KEY = "t3code:status-list-folded";
/** Tickets come and go; the list of folded ones does not grow with them for ever. */
const FOLDED_MAX = 100;
const Folded = Schema.Array(Schema.String);
const NONE_FOLDED: typeof Folded.Type = [];

/** The place in this chat where the owner answers for a sub-session: its card, else the bar. */
function leadToAnswer(list: Element | null, { card }: StatusRow) {
  const chat = list?.closest("[data-chat-column]");
  const place =
    (card === null ? null : chat?.querySelector(`[data-child-approval="${CSS.escape(card)}"]`)) ??
    chat?.querySelector("[data-harness-next-step]");
  if (!(place instanceof HTMLElement)) return;
  place.scrollIntoView({ block: "nearest" });
  // The place and not its button: a key still held down would answer.
  place.tabIndex = -1;
  place.focus();
}

/** What the sub-sessions of a chat do, always in sight above its conversation. */
export function ChatStatusList({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  return threadRef === null ? null : <ListOfChat threadRef={threadRef} />;
}

function ListOfChat({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const list = useAtomValue(statusOfChatAtom(threadRef));
  return list === null || list.rows.length === 0 ? null : (
    // Another chat starts with its own rows folded or shown.
    <ChatStatusListView key={list.key} list={list} />
  );
}

function ChatStatusListView({ list }: { readonly list: TicketStatus }) {
  const gt = useGT();
  const m = useMessages();
  const ref = useRef<HTMLElement>(null);
  const [foldedOnes, setFoldedOnes] = useLocalStorage(FOLDED_KEY, NONE_FOLDED, Folded);
  const [all, setAll] = useState(false);
  const [mergedShown, setMergedShown] = useState(false);

  const id = list.code ?? list.key;
  const cramped = useAtomValue(cardIsCrampedAtom(threadKey(list.chat)));
  // A test's card below needs the room; the owner can still open it, only for now.
  const [openedForNow, setOpenedForNow] = useState(false);
  const folded = cramped ? !openedForNow : foldedOnes.includes(id);
  const { rows, more, merged } = shownRows(list.rows, { all, merged: mergedShown });
  const counts = statesCopy(list.rows, m);
  const onNeedsYou = (row: StatusRow) => leadToAnswer(ref.current, row);

  return (
    <section
      ref={ref}
      aria-label={gt`Sub-sessions`}
      data-harness-status-list=""
      className="flex max-h-1/2 shrink-0 flex-col overflow-y-auto border-b border-border px-6 pt-3.5 pb-3 in-data-[harness-session-tab=interview]:hidden"
    >
      <button
        type="button"
        aria-expanded={!folded}
        className="flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-md text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() =>
          cramped
            ? setOpenedForNow(!openedForNow)
            : setFoldedOnes((ones) =>
                ones.includes(id)
                  ? ones.filter((one) => one !== id)
                  : [...ones, id].slice(-FOLDED_MAX),
              )
        }
      >
        <span className="text-harness-nav font-semibold text-label-primary">{counts.total}</span>
        {counts.needsYou === null ? null : (
          <span className="font-semibold text-warning">{counts.needsYou}</span>
        )}
        <span className="min-w-0 grow truncate text-label-secondary">
          {counts.others.join(" · ")}
        </span>
        <ChevronUpIcon
          aria-hidden
          className={cn("size-4 shrink-0 text-label-secondary", folded && "rotate-180")}
        />
      </button>
      {folded ? null : (
        <>
          <StatusRows rows={rows} onNeedsYou={onNeedsYou} />
          {more > 0 || merged > 0 ? (
            <div className="flex shrink-0 gap-4 pt-1 ps-5 text-xs">
              {more > 0 ? (
                <InlineButton aria-expanded={all} onClick={() => setAll(!all)}>
                  {all ? gt`Show fewer` : gt`Show ${{ count: more }} more`}
                </InlineButton>
              ) : null}
              {merged > 0 ? (
                <InlineButton
                  aria-expanded={mergedShown}
                  onClick={() => setMergedShown(!mergedShown)}
                >
                  {gt`${{ count: merged }} merged`}
                </InlineButton>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
