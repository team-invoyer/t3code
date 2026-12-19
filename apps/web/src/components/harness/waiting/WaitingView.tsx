import type {
  HarnessCardAction,
  HarnessOwnerCard,
  HarnessSettingsCard,
} from "@t3tools/contracts/harnessWaiting";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTime } from "~/timestampFormat";

import { WaitingIconGlyph } from "./WaitingIcons";
import {
  visibleWaitingItems,
  WAITING_FILTERS,
  waitingCounts,
  type WaitingFilter,
  type WaitingGroup,
  type WaitingItem,
} from "./waitingModel";

export interface WaitingViewProps {
  readonly items: ReadonlyArray<WaitingItem>;
  readonly now: number;
  /** The owner's click on a card: books, posts or creates (accept), or drops it (dismiss). */
  readonly onCardAction: (card: HarnessOwnerCard, action: HarnessCardAction) => Promise<void>;
  readonly onApproveSettings: (card: HarnessSettingsCard) => Promise<void>;
  /** The owner read a notice: it leaves the list. */
  readonly onDismissNotice: (id: string) => Promise<void>;
}

const GROUP_DOT: Record<WaitingGroup, string> = {
  coding: "bg-primary",
  shipping: "bg-success",
  bookkeeping: "bg-warning",
  setup: "bg-label-tertiary",
};

function tileClass(item: WaitingItem) {
  if (item.group === "setup") return "bg-muted text-label-tertiary";
  if (item.icon === "pullRequest") return "bg-info-subtle text-info";
  if (item.group === "shipping") return "bg-success-subtle text-success";
  if (item.group === "bookkeeping") return "bg-warning-subtle text-warning";
  return "bg-accent-subtle text-primary";
}

type OpenDialog =
  | { readonly type: "card"; readonly card: HarnessOwnerCard }
  | { readonly type: "settings"; readonly card: HarnessSettingsCard }
  | null;

export function WaitingView({
  items,
  now,
  onCardAction,
  onApproveSettings,
  onDismissNotice,
}: WaitingViewProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<WaitingFilter>("all");
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { counts, decisions, setup, oldest } = waitingCounts(items);
  const visible = visibleWaitingItems(items, filter);
  const age = (since: string | null) =>
    since === null ? "" : (formatRelativeTime(since, now, m)?.value ?? "");

  const filterLabel: Record<WaitingFilter, string> = {
    all: gt`All ${{ count: counts.all }}`,
    gates: gt`Gates ${{ count: counts.gates }}`,
    questions: gt`Questions ${{ count: counts.questions }}`,
    hours: gt`Hours ${{ count: counts.hours }}`,
    setup: gt`Setup ${{ count: counts.setup }}`,
  };
  const groupLabel: Record<WaitingGroup, { title: string; note: string }> = {
    coding: { title: gt`Holds up coding`, note: gt`sessions sit idle` },
    shipping: { title: gt`Holds up shipping`, note: gt`done, needs your sign-off` },
    bookkeeping: { title: gt`Bookkeeping`, note: gt`nothing waits on it` },
    setup: { title: gt`Setup needs a hand`, note: gt`not decisions · not in the badge` },
  };

  const run = async (key: string, work: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(key);
    // `.finally`, not try/finally: React Compiler skips components with a `finally` clause.
    await work()
      .then(() => setDialog(null))
      .finally(() => setBusy(null));
  };

  const act = (item: WaitingItem) => {
    const action = item.action;
    switch (action.type) {
      case "thread":
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(action.thread),
        });
        return;
      case "route":
        void navigate({ to: action.to });
        return;
      case "book":
        void run(action.card.id, () => onCardAction(action.card, "accept"));
        return;
      case "card":
        setDialog({ type: "card", card: action.card });
        return;
      case "settings":
        setDialog({ type: "settings", card: action.card });
        return;
      case "notice":
        void run(item.id, () => onDismissNotice(action.id));
        return;
    }
  };

  const groups = new Map<WaitingGroup, Array<WaitingItem>>();
  for (const item of visible) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
  const firstId = visible[0]?.id;

  return (
    <>
      <div className="flex h-7.5 shrink-0 items-center gap-2.5">
        <p className="text-lg font-semibold text-label-primary">
          <T>
            <Var>{items.length}</Var> waiting
          </T>
        </p>
        <p className="min-w-0 grow truncate text-xs text-label-secondary">
          {oldest === null
            ? gt`${{ decisions }} decisions · ${{ setup }} setup`
            : gt`${{ decisions }} decisions · ${{ setup }} setup · oldest ${{ age: age(oldest) }}`}
        </p>
        <ToggleGroup
          aria-label={gt`Filter`}
          value={[filter]}
          onValueChange={(next) => {
            const value = next[0];
            if (value !== undefined && (WAITING_FILTERS as ReadonlyArray<string>).includes(value))
              setFilter(value as WaitingFilter);
          }}
        >
          {WAITING_FILTERS.map((key) => (
            <Toggle key={key} value={key}>
              {filterLabel[key]}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {visible.length === 0 ? (
        <p className="mt-3.5 text-xs text-label-secondary">
          <T>Nothing waits on you.</T>
        </p>
      ) : (
        <div
          className="mt-3.5 flex flex-col overflow-clip rounded-harness-card border border-border"
          data-harness-waiting-list=""
        >
          {[...groups].map(([group, rows]) => (
            <section key={group} aria-label={groupLabel[group].title}>
              <div className="flex h-7 items-center gap-2 border-b border-border bg-muted px-3">
                <span className={cn("size-2 shrink-0 rounded-sm", GROUP_DOT[group])} />
                <p
                  className={cn(
                    "text-xs font-semibold",
                    group === "setup" ? "text-label-secondary" : "text-label-primary",
                  )}
                >
                  {groupLabel[group].title}
                </p>
                <p
                  className={cn(
                    "grow text-xs",
                    group === "setup" ? "text-label-tertiary" : "text-label-secondary",
                  )}
                >
                  {groupLabel[group].note}
                </p>
                <p className="font-mono text-2xs text-label-tertiary">{rows.length}</p>
              </div>
              {rows.map((item) => {
                const setupRow = item.group === "setup";
                return (
                  <div
                    key={item.id}
                    className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border px-3 last:border-b-0"
                    data-harness-waiting-item={item.id}
                  >
                    <span
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-md",
                        tileClass(item),
                      )}
                    >
                      <WaitingIconGlyph icon={item.icon} />
                    </span>
                    <p
                      className={cn(
                        "w-23 shrink-0 font-mono text-xs",
                        setupRow ? "text-label-secondary" : "font-medium text-accent-text",
                      )}
                    >
                      {item.ticket ?? ""}
                    </p>
                    <p
                      className={cn(
                        "min-w-0 grow truncate text-harness-nav text-label-primary",
                        !setupRow && "font-medium",
                      )}
                    >
                      {item.title}
                      {item.detail ? (
                        <span
                          className={cn(
                            "text-xs font-normal",
                            setupRow ? "text-label-tertiary" : "text-label-secondary",
                          )}
                        >
                          {` · ${item.detail}`}
                        </span>
                      ) : null}
                    </p>
                    <p
                      className={cn(
                        "w-18 shrink-0 text-right text-xs",
                        item.urgent
                          ? "text-warning"
                          : setupRow
                            ? "text-label-tertiary"
                            : "text-label-secondary",
                      )}
                    >
                      {age(item.since)}
                    </p>
                    <div className="flex min-w-28 shrink-0 justify-end gap-1">
                      {item.dismissNotice === undefined ? null : (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy !== null}
                          onClick={() => {
                            const id = item.dismissNotice;
                            if (id !== undefined) void run(item.id, () => onDismissNotice(id));
                          }}
                        >
                          {gt`Dismiss`}
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant={setupRow ? "ghost" : item.id === firstId ? "default" : "outline"}
                        disabled={busy !== null}
                        onClick={() => act(item)}
                      >
                        {item.action.label}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {dialog?.type === "card" ? (
          <CardDialogBody
            card={dialog.card}
            busy={busy !== null}
            onAct={(action) => run(dialog.card.id, () => onCardAction(dialog.card, action))}
          />
        ) : dialog?.type === "settings" ? (
          <SettingsDialogBody
            card={dialog.card}
            busy={busy !== null}
            onApprove={() => run(dialog.card.folder, () => onApproveSettings(dialog.card))}
          />
        ) : null}
      </Dialog>
    </>
  );
}

/** Agent-written text: rendered as plain text, never as HTML. */
function PlainText({ text }: { readonly text: string }) {
  return (
    <p
      className="whitespace-pre-wrap rounded-harness-card border border-border p-3 text-xs text-label-primary"
      data-harness-card-text=""
    >
      {text}
    </p>
  );
}

function CardDialogBody({
  card,
  busy,
  onAct,
}: {
  readonly card: HarnessOwnerCard;
  readonly busy: boolean;
  readonly onAct: (action: HarnessCardAction) => void;
}) {
  const gt = useGT();
  const proposal = card.proposal;
  const title =
    proposal.kind === "clientDraft"
      ? gt`Reply to the client on ${{ code: card.ticketCode }}`
      : proposal.kind === "task"
        ? gt`New task from ${{ code: card.ticketCode }}`
        : gt`Time entry on ${{ code: card.ticketCode }}`;
  const accept =
    proposal.kind === "clientDraft"
      ? gt`Approve and post`
      : proposal.kind === "task"
        ? gt`Create task`
        : gt`Book ${{ hours: proposal.hours }}h`;
  return (
    <DialogPopup className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {proposal.kind === "clientDraft"
            ? proposal.label
            : proposal.kind === "task"
              ? `${proposal.project.name}${proposal.parentCode ? ` · ${proposal.parentCode}` : ""}`
              : (proposal.chain ?? "")}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {proposal.kind === "task" ? (
          <p className="text-sm font-medium text-label-primary">{proposal.title}</p>
        ) : null}
        {card.unconfirmedAt === null ? null : (
          <p
            role="status"
            className="rounded-md bg-warning-subtle px-2 py-1.5 text-xs text-warning"
          >
            {gt`Invoyer did not confirm the last write. Check Invoyer first.`}
          </p>
        )}
        <PlainText text={proposal.kind === "clientDraft" ? proposal.text : proposal.description} />
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={() => onAct("dismiss")}>
          <T>Dismiss</T>
        </Button>
        <Button disabled={busy} onClick={() => onAct("accept")}>
          {accept}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

function SettingsDialogBody({
  card,
  busy,
  onApprove,
}: {
  readonly card: HarnessSettingsCard;
  readonly busy: boolean;
  readonly onApprove: () => void;
}) {
  return (
    <DialogPopup className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>
          <T>Claude settings in this folder</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Sessions in <Var>{card.folder}</Var> wait until you approve these hooks and permissions
            as they are now.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {card.sources.map((source) => (
          <div key={source.path} className="flex flex-col gap-1">
            <p className="font-mono text-2xs text-label-secondary">{source.path}</p>
            <PlainText text={source.text} />
          </div>
        ))}
      </DialogPanel>
      <DialogFooter>
        <Button disabled={busy} onClick={onApprove}>
          <T>Approve settings</T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
