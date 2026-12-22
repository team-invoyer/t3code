import { harnessTaskCode } from "@t3tools/contracts/harnessTools";
import type { TicketDetail, TicketWriteResult } from "@t3tools/contracts/tickets";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { useState, type FormEvent, type ReactNode } from "react";

import {
  Dot,
  ErrorLine,
  HarnessPage,
  Muted,
  PageHeading,
  PillButton,
  TopBarAction,
} from "../tools/HarnessPage";
import { useHarnessRead, useHarnessSource } from "../tools/harnessSource";

// shortcut: Invoyer's task types are not mapped yet (U14 P3); 3 is the type U8 creates with.
const FEATURE_TYPE = 3;

const FIELD =
  "flex h-8 items-center rounded-lg border border-input bg-card px-2.5 text-harness-nav text-label-primary outline-none focus:border-primary focus:ring-3 focus:ring-accent-subtle focus:ring-inset";

type Parent =
  | { readonly status: "none" }
  | { readonly status: "loading"; readonly code: string }
  | { readonly status: "found"; readonly code: string; readonly ticket: TicketDetail }
  | { readonly status: "missing"; readonly code: string };

/** G2: creates a task in Invoyer; a parent code makes it a subtask in the parent's project. */
export function NewTaskScreen() {
  const gt = useGT();
  const navigate = useNavigate();
  const source = useHarnessSource();
  const [projects] = useHarnessRead("invoyerProjects", (read) => read.invoyerProjects());
  const [projectId, setProjectId] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [parentCode, setParentCode] = useState("");
  const [lookup, setParent] = useState<Parent>({ status: "none" });
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<TicketWriteResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const checkParent = (raw: string) => {
    const code = harnessTaskCode(raw);
    if (raw.trim() === "" || code === null) {
      setParent({ status: "none" });
      return;
    }
    setParent({ status: "loading", code });
    source.ticket(code).then(
      (ticket) => setParent({ status: "found", code, ticket }),
      () => setParent({ status: "missing", code }),
    );
  };

  // A lookup counts only while the field still names its task.
  const parent: Parent =
    lookup.status !== "none" && lookup.code === harnessTaskCode(parentCode)
      ? lookup
      : { status: "none" };
  const lockedProject = parent.status === "found" ? parent.ticket.project : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setResult(null);
    if (title.trim() === "") {
      setError(gt`Create failed: title is required.`);
      return;
    }
    if (parentCode.trim() !== "" && parent.status !== "found") {
      setError(gt`Check the parent task code first.`);
      return;
    }
    const write =
      parent.status === "found"
        ? source.createSubtask({
            parentCode: parent.ticket.code,
            title: title.trim(),
            type: FEATURE_TYPE,
            scope: description,
          })
        : projectId === null
          ? null
          : source.createTask({
              projectId,
              title: title.trim(),
              type: FEATURE_TYPE,
              scope: description,
            });
    if (write === null) {
      setError(gt`Choose an Invoyer project.`);
      return;
    }
    setSending(true);
    write.then(
      (written) => {
        setSending(false);
        setResult(written);
      },
      (failure: Error) => {
        setSending(false);
        setError(failure.message);
      },
    );
  };

  return (
    <HarnessPage
      title={gt`New task`}
      subtitle={gt`Creates a task in Invoyer, in any project of your account`}
      action={
        <TopBarAction
          onClick={() => void navigate({ to: "/new-session" })}
        >{gt`New session`}</TopBarAction>
      }
    >
      <PageHeading
        title={gt`New task`}
        description={gt`Creates a task in Invoyer. A parent code makes it a subtask in the parent's project.`}
      />
      <form className="flex w-130 flex-col gap-3" onSubmit={submit} noValidate>
        <Field label={gt`Project`} htmlFor="harness-task-project">
          {lockedProject ? (
            <div className={`${FIELD} gap-2 border-border bg-muted text-label-secondary`}>
              <span className="grow">{lockedProject.name}</span>
              <span className="text-2xs text-label-tertiary">{gt`from the parent task`}</span>
            </div>
          ) : (
            <select
              id="harness-task-project"
              className={FIELD}
              value={projectId ?? ""}
              onChange={(event) =>
                setProjectId(event.target.value === "" ? null : Number(event.target.value))
              }
            >
              <option value="">{gt`Choose a project`}</option>
              {projects.status === "ready"
                ? projects.data.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))
                : null}
            </select>
          )}
        </Field>
        {projects.status === "failed" ? <ErrorLine>{projects.error.message}</ErrorLine> : null}
        <Field label={gt`Title`} htmlFor="harness-task-title">
          <input
            id="harness-task-title"
            className={FIELD}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label={gt`Type`} htmlFor="harness-task-type">
          <select id="harness-task-type" className={`${FIELD} w-55`} value={FEATURE_TYPE} disabled>
            <option value={FEATURE_TYPE}>{gt({ context: "Invoyer task type" })`Feature`}</option>
          </select>
        </Field>
        <Field label={gt`Description`} htmlFor="harness-task-description">
          <textarea
            id="harness-task-description"
            className={`${FIELD} h-22 items-start py-1.75 leading-4.5`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <Field label={gt`Parent task code (optional)`} htmlFor="harness-task-parent">
          <input
            id="harness-task-parent"
            className={`${FIELD} w-55 font-mono`}
            value={parentCode}
            spellCheck={false}
            onChange={(event) => setParentCode(event.target.value)}
            onBlur={() => checkParent(parentCode)}
          />
          {parent.status === "found" ? (
            <p className="flex items-center gap-1.5 text-xs text-label-secondary">
              <Dot tone="success" />
              {gt`${{ title: parent.ticket.title }} · the new task becomes its subtask`}
            </p>
          ) : null}
          {parent.status === "missing" ? (
            <p role="alert" className="text-xs text-destructive">
              <T>
                Parent <Var>{parent.code}</Var> not found in Invoyer.
              </T>
            </p>
          ) : null}
        </Field>
        <div className="flex items-center gap-2">
          <PillButton tone="primary" tall type="submit" disabled={sending}>
            {gt`Create in Invoyer`}
          </PillButton>
          <Muted>{gt`Stage starts at 1 Not started`}</Muted>
        </div>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        {result ? <Created result={result} /> : null}
      </form>
    </HarnessPage>
  );
}

function Created(props: { readonly result: TicketWriteResult }) {
  const gt = useGT();
  const code = props.result.code;
  if (props.result.outcome === "not_confirmed") {
    return (
      <p role="status" className="rounded-md bg-warning-subtle px-2 py-1.5 text-xs text-warning">
        {gt`Invoyer did not confirm the task. Check Invoyer before creating it again.`}
      </p>
    );
  }
  return (
    <div role="status" className="flex items-center gap-2 text-xs">
      <span className="grow font-mono font-medium text-label-primary">
        {code ? gt`${{ code }} created` : gt`Task created`}
      </span>
      {code ? (
        <Link
          to="/new-session"
          search={{ code }}
          className="rounded-full bg-primary px-2.5 py-1 font-medium text-primary-foreground"
        >
          {gt({ context: "verb, starts a brainstorm session" })`Brainstorm`}
        </Link>
      ) : null}
    </div>
  );
}

function Field(props: {
  readonly label: string;
  readonly htmlFor: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={props.htmlFor} className="text-xs font-medium text-label-secondary">
        {props.label}
      </label>
      {props.children}
    </div>
  );
}
