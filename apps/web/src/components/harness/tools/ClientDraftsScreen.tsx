import type { HarnessClientDraft } from "@t3tools/contracts/harnessTools";
import { useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import {
  ErrorLine,
  HarnessPage,
  ListBox,
  Muted,
  PageHeading,
  PillButton,
  ROW,
  SectionHeading,
} from "./HarnessPage";
import { useHarnessRead, useHarnessSource } from "./harnessSource";

type Decided = {
  readonly id: string;
  readonly ticketCode: string;
  readonly text: string;
  readonly outcome: "posted" | "notConfirmed" | "discarded";
};

/** T3: agent-written client texts. Nothing reaches Invoyer until the owner clicks Approve and post. */
export function ClientDraftsScreen() {
  const gt = useGT();
  const [drafts, reload] = useHarnessRead("drafts", (read) => read.drafts());
  const [decided, setDecided] = useState<ReadonlyArray<Decided>>([]);
  const pending =
    drafts.status === "ready"
      ? drafts.data.filter((draft) => !decided.some((entry) => entry.id === draft.id))
      : [];

  const onDecided = (entry: Decided) => {
    setDecided((current) => [entry, ...current]);
    reload();
  };

  return (
    <HarnessPage
      title={gt`Client drafts`}
      subtitle={gt`${{ count: pending.length }} waiting for your approval`}
    >
      <PageHeading
        title={gt`Client drafts`}
        description={gt`Texts an agent wrote for a ticket. Nothing is posted to Invoyer until you approve it here.`}
      />
      {drafts.status === "failed" ? <ErrorLine>{drafts.error.message}</ErrorLine> : null}
      {drafts.status === "ready" && pending.length === 0 ? (
        <Muted>{gt`No drafts wait for you.`}</Muted>
      ) : null}
      {pending.map((draft) => (
        <DraftCard key={draft.id} draft={draft} onDecided={onDecided} />
      ))}
      {decided.length > 0 ? (
        <div className="flex flex-col gap-2">
          <SectionHeading title={gt`Decided`} />
          <ListBox>
            {decided.map((entry) => (
              <div key={entry.id} className={ROW}>
                <span className="w-26 shrink-0 font-mono text-xs text-label-secondary">
                  {entry.ticketCode}
                </span>
                <span className="min-w-0 grow truncate text-harness-nav text-label-secondary">
                  {entry.text}
                </span>
                <span
                  className={cn(
                    "w-30 shrink-0 text-right text-2xs",
                    entry.outcome === "notConfirmed" ? "text-warning" : "text-label-tertiary",
                  )}
                >
                  {entry.outcome === "posted"
                    ? gt({ context: "draft outcome" })`Posted`
                    : entry.outcome === "notConfirmed"
                      ? gt`Not confirmed`
                      : gt({ context: "draft outcome" })`Discarded`}
                </span>
              </div>
            ))}
          </ListBox>
        </div>
      ) : null}
    </HarnessPage>
  );
}

function DraftCard(props: {
  readonly draft: HarnessClientDraft;
  readonly onDecided: (entry: Decided) => void;
}) {
  const gt = useGT();
  const source = useHarnessSource();
  const { draft } = props;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(draft.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edited = text !== draft.text;

  const approve = () => {
    setBusy(true);
    setError(null);
    source.approveDraft(draft, text).then(
      (result) =>
        props.onDecided({
          id: draft.id,
          ticketCode: draft.ticketCode,
          text,
          outcome: result.outcome === "confirmed" ? "posted" : "notConfirmed",
        }),
      (failure: Error) => {
        setBusy(false);
        setError(failure.message);
      },
    );
  };

  const discard = () => {
    setBusy(true);
    setError(null);
    source.discardDraft(draft).then(
      () =>
        props.onDecided({ id: draft.id, ticketCode: draft.ticketCode, text, outcome: "discarded" }),
      (failure: Error) => {
        setBusy(false);
        setError(failure.message);
      },
    );
  };

  return (
    <article
      aria-label={gt`Draft for ${{ code: draft.ticketCode }}`}
      className={cn(
        "flex flex-col gap-2 rounded-harness-card border p-3",
        editing ? "border-primary" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-2xs leading-3.5 text-label-tertiary">{gt`Comment to the client on`}</span>
        <span className="font-mono text-harness-nav font-medium text-accent-text">
          {draft.ticketCode}
        </span>
      </div>
      <div className="flex flex-col gap-1 rounded-lg bg-muted px-2.5 py-2">
        <div className="flex gap-2.5 text-2xs leading-3.5">
          <span className="grow text-label-tertiary">{gt`Written by the agent, not checked by the app`}</span>
          <span className="font-medium text-label-secondary">{draft.label}</span>
        </div>
        {editing ? (
          <textarea
            aria-label={gt`Draft text`}
            className="min-h-14 max-w-190 rounded-lg border border-input bg-card px-2.5 py-2 text-harness-nav leading-4.5 text-label-primary outline-none focus:border-primary"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        ) : (
          <p className="max-w-190 text-harness-nav leading-4.5 whitespace-pre-wrap text-label-primary">
            {text}
          </p>
        )}
      </div>
      {draft.unconfirmedAt === null ? null : (
        <p role="status" className="rounded-md bg-warning-subtle px-2 py-1.5 text-xs text-warning">
          {gt`Invoyer did not confirm the last write. Check Invoyer first.`}
        </p>
      )}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <div className="flex items-center gap-2">
        <PillButton tone="primary" disabled={busy || text.trim() === ""} onClick={approve}>
          {gt`Approve and post`}
        </PillButton>
        <PillButton disabled={busy} onClick={() => setEditing((value) => !value)}>
          {editing ? gt`Done editing` : gt({ context: "verb, edits a draft" })`Edit`}
        </PillButton>
        <PillButton disabled={busy} onClick={discard}>
          {gt({ context: "verb, discards a draft" })`Discard`}
        </PillButton>
        <p className="grow text-right text-2xs leading-3.5 text-label-tertiary">
          {edited
            ? gt`Edited by you · posts your text, not the agent's`
            : gt`From the session ${{ threadId: draft.threadId }}`}
        </p>
      </div>
    </article>
  );
}
