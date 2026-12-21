import {
  harnessPartOfStage,
  harnessTaskCode,
  type HarnessSessionPreview,
} from "@t3tools/contracts/harnessTools";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import {
  Dot,
  ErrorLine,
  HarnessPage,
  ListBox,
  Muted,
  PageHeading,
  PillButton,
  ROW,
  SectionHeading,
  StagePill,
  TopBarAction,
} from "../tools/HarnessPage";
import {
  HarnessSourceError,
  todayIsoDate,
  useHarnessRead,
  useHarnessSource,
} from "../tools/harnessSource";

type Lookup =
  | { readonly status: "idle" }
  | { readonly status: "invalid" }
  | { readonly status: "loading"; readonly code: string }
  | { readonly status: "missing"; readonly code: string }
  | { readonly status: "failed"; readonly code: string; readonly message: string }
  | {
      readonly status: "ready";
      readonly preview: HarnessSessionPreview;
      readonly running: string | null;
    };

/** G1: every session belongs to one task; the owner types only its code. */
export function NewSessionScreen(props: { readonly initialCode?: string | undefined }) {
  const gt = useGT();
  const navigate = useNavigate();
  const source = useHarnessSource();
  const [code, setCode] = useState(props.initialCode ?? "");
  const [lookup, setLookup] = useState<Lookup>({ status: "idle" });
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [today] = useHarnessRead(`today:${todayIsoDate()}`, (read) => read.today(todayIsoDate()));

  const look = (raw: string) => {
    setStartError(null);
    const valid = harnessTaskCode(raw);
    if (valid === null) {
      setLookup({ status: "invalid" });
      return;
    }
    setLookup({ status: "loading", code: valid });
    Promise.all([source.sessionPreview(valid), source.runningSession(valid)]).then(
      ([preview, running]) => setLookup({ status: "ready", preview, running }),
      (error: unknown) =>
        setLookup(
          error instanceof HarnessSourceError && error.reason === "not-found"
            ? { status: "missing", code: valid }
            : { status: "failed", code: valid, message: String((error as Error).message ?? error) },
        ),
    );
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    look(code);
  };

  const start = (preview: HarnessSessionPreview) => {
    setStarting(true);
    setStartError(null);
    source.continueSession(preview.code).then(
      ({ threadId }) => {
        setStarting(false);
        source.openSession(threadId);
      },
      (error: Error) => {
        setStarting(false);
        setStartError(error.message);
      },
    );
  };

  const selected = lookup.status === "ready" ? lookup.preview.code : null;

  return (
    <HarnessPage
      title={gt`New session`}
      subtitle={gt`Every session belongs to one Invoyer task`}
      action={
        <TopBarAction
          onClick={() => void navigate({ to: "/new-task" })}
        >{gt`New task`}</TopBarAction>
      }
    >
      <PageHeading
        title={gt`Which task?`}
        description={gt`Type a task code. Resolver reads the ticket, picks the part from its stage and opens the folder its project is linked to.`}
      />
      <form className="flex w-130 flex-col gap-1" onSubmit={submit} noValidate>
        <label htmlFor="harness-task-code" className="text-xs font-medium text-label-secondary">
          {gt`Task code`}
        </label>
        <div className="flex h-8 items-center gap-2.5 rounded-lg border border-input bg-card px-2.5 focus-within:border-primary focus-within:ring-3 focus-within:ring-accent-subtle focus-within:ring-inset">
          <input
            id="harness-task-code"
            className="min-w-0 grow bg-transparent font-mono text-harness-nav font-medium text-label-primary outline-none placeholder:text-label-tertiary"
            value={code}
            autoComplete="off"
            spellCheck={false}
            // oxlint-disable-next-line t3code/no-untranslated-copy -- An example task code.
            placeholder="KAS-042"
            onChange={(event) => setCode(event.target.value)}
          />
          <span className="text-xs text-label-tertiary">{gt`↵ to start`}</span>
        </div>
        {lookup.status === "invalid" ? (
          <p role="alert" className="text-xs text-destructive">
            {gt`That is not a task code. Type only a code, such as KAS-042.`}
          </p>
        ) : (
          <Muted>{gt`Only a code. Subtasks work too, for example NORD-121-2.`}</Muted>
        )}
      </form>

      {lookup.status === "loading" ? <Muted>{gt`Reading the ticket…`}</Muted> : null}
      {lookup.status === "missing" ? (
        <ErrorLine>
          <T>
            <Var>{lookup.code}</Var>: no such task in Invoyer.
          </T>
        </ErrorLine>
      ) : null}
      {lookup.status === "failed" ? <ErrorLine>{lookup.message}</ErrorLine> : null}
      {lookup.status === "ready" ? (
        <PreviewCard
          preview={lookup.preview}
          running={lookup.running}
          starting={starting}
          startError={startError}
          onStart={() => start(lookup.preview)}
          onOpen={(threadId) => source.openSession(threadId)}
        />
      ) : null}

      <div className="flex flex-col gap-2">
        <SectionHeading
          title={gt`Planned today`}
          note={gt`from Invoyer's day plan · click a row to fill the code`}
        />
        {today.status === "failed" ? <ErrorLine>{today.error.message}</ErrorLine> : null}
        {today.status === "ready" ? (
          today.data.length === 0 ? (
            <Muted>{gt`No tasks planned today.`}</Muted>
          ) : (
            <ListBox>
              {today.data.map((ticket) => (
                <button
                  key={ticket.code}
                  type="button"
                  className={cn(
                    ROW,
                    "cursor-pointer text-left outline-none focus-visible:bg-muted",
                  )}
                  onClick={() => {
                    setCode(ticket.code);
                    look(ticket.code);
                  }}
                >
                  <span
                    className={cn(
                      "w-24 shrink-0 font-mono text-xs",
                      ticket.finished ? "text-label-tertiary" : "font-medium text-accent-text",
                    )}
                  >
                    {ticket.code}
                  </span>
                  <span
                    className={cn(
                      "grow truncate text-harness-nav",
                      ticket.finished ? "text-label-tertiary line-through" : "text-label-primary",
                    )}
                  >
                    {ticket.title}
                  </span>
                  <span className="w-37.5 shrink-0 text-xs text-label-secondary">
                    {ticket.stage} {ticket.stageLabel}
                  </span>
                  <span
                    className={cn(
                      "w-16 shrink-0 text-right text-xs",
                      selected === ticket.code
                        ? "font-medium text-accent-text"
                        : "text-label-secondary",
                    )}
                  >
                    {selected === ticket.code
                      ? gt`Selected`
                      : ticket.finished
                        ? gt({ context: "ticket state" })`Done`
                        : gt({ context: "verb, fills the task code" })`Use`}
                  </span>
                </button>
              ))}
            </ListBox>
          )
        ) : null}
      </div>
    </HarnessPage>
  );
}

function PreviewCard(props: {
  readonly preview: HarnessSessionPreview;
  readonly running: string | null;
  readonly starting: boolean;
  readonly startError: string | null;
  readonly onStart: () => void;
  readonly onOpen: (threadId: string) => void;
}) {
  const gt = useGT();
  const { preview } = props;
  const part = harnessPartOfStage(preview.stage);
  const partLabel =
    part === "blocked"
      ? gt`Blocked · opens on its questions`
      : part === 1
        ? gt`→ 1 · Brainstorm`
        : part === 2
          ? gt`→ 2 · Coding`
          : gt`→ 3 · Testing and shipping`;
  const branch = `feature/${preview.code}`;
  return (
    <section
      aria-label={gt`Session preview`}
      className="flex w-130 flex-col gap-2 rounded-harness-card border border-border p-3"
    >
      <div className="flex items-baseline gap-2">
        <h3 className="text-harness-nav font-semibold text-label-primary">{preview.title}</h3>
        <span className="font-mono text-xs font-medium text-accent-text">{preview.code}</span>
        {preview.project ? (
          <span className="text-xs text-label-tertiary">{preview.project.name}</span>
        ) : null}
      </div>
      <dl className="flex flex-col gap-1 border-t border-border pt-2 text-xs">
        <PreviewRow label={gt`Stage`}>
          <StagePill stage={preview.stage} label={preview.stageLabel} />
        </PreviewRow>
        <PreviewRow label={gt`Part`}>
          <span
            className={cn(
              "font-medium",
              part === "blocked" ? "text-destructive" : "text-label-primary",
            )}
          >
            {partLabel}
          </span>
        </PreviewRow>
        <PreviewRow label={gt`Folder`}>
          {preview.folder ? (
            <span className="font-mono text-label-primary">{preview.folder}</span>
          ) : (
            <span className="text-destructive">{gt`Project has no folder`}</span>
          )}
        </PreviewRow>
        <PreviewRow label={gt`Branch`}>
          <span className="font-mono text-label-primary">{gt`${{ branch }} · own branch`}</span>
        </PreviewRow>
        {}
        <PreviewRow label="Chrome">
          <span className="flex items-center gap-1.5 text-label-primary">
            <Dot tone="success" />
            {gt`On for this main session`}
          </span>
        </PreviewRow>
      </dl>
      {preview.blockedReason ? (
        <p className="text-xs text-destructive">{preview.blockedReason}</p>
      ) : null}
      {props.startError ? <ErrorLine>{props.startError}</ErrorLine> : null}
      <div className="flex items-center gap-2">
        {props.running !== null ? (
          <>
            <p className="grow text-xs text-label-secondary">{gt`A session already runs for this task.`}</p>
            <PillButton tone="primary" onClick={() => props.onOpen(props.running ?? "")}>
              {gt({ context: "verb, opens a session" })`Open`}
            </PillButton>
          </>
        ) : preview.folder === null ? (
          <>
            <p className="grow text-xs text-label-secondary">{gt`Link the project to a folder first.`}</p>
            <Link to="/projects" className="text-xs font-medium text-accent-text">
              {gt`Link →`}
            </Link>
          </>
        ) : props.starting ? (
          <p className="flex grow items-center gap-1.5 text-xs text-label-primary">
            <Dot tone="primary" />
            {gt`Starting… opens when ready`}
          </p>
        ) : (
          <>
            <p className="grow text-xs text-label-secondary">{gt`No session runs for this task yet.`}</p>
            <PillButton tone="primary" onClick={props.onStart}>
              {gt({ context: "verb, starts a session" })`Start`}
            </PillButton>
          </>
        )}
      </div>
    </section>
  );
}

function PreviewRow(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-center">
      <dt className="w-24 shrink-0 text-label-secondary">{props.label}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}
