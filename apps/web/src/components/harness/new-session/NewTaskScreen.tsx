import { harnessTaskCode } from "@t3tools/contracts/harnessTools";
import type { TicketDetail, TicketWriteResult } from "@t3tools/contracts/tickets";
import { steady } from "~/lib/steadyPresses";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { Dot, ErrorLine, HarnessPage, PillButton, TopBarAction } from "../tools/HarnessPage";
import { useHarnessRead, useHarnessSource } from "../tools/harnessSource";
import { TicketSessionButton } from "../tickets/TicketSessionButton";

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
  const [result, setResult] = useState<(TicketWriteResult & { readonly title: string }) | null>(
    null,
  );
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
    setResult(null);
    write.then(
      (written) => {
        setSending(false);
        setResult({ ...written, title: title.trim() });
        // The project stays for the next one. Of a doubtful one nothing may be lost.
        if (written.outcome === "confirmed") {
          setTitle("");
          setDescription("");
          setParentCode("");
        }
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
      action={
        <TopBarAction
          onClick={() => void navigate({ to: "/new-session" })}
        >{gt`New session`}</TopBarAction>
      }
    >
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
              {parent.ticket.title}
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
        <PillButton
          {...steady("new task")}
          tone="primary"
          tall
          type="submit"
          className="self-start"
          disabled={sending}
        >
          {gt`Create in Invoyer`}
        </PillButton>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        {result ? <Created result={result} /> : null}
      </form>
    </HarnessPage>
  );
}

function Created({
  result: { code, outcome, title },
}: {
  readonly result: TicketWriteResult & { readonly title: string };
}) {
  const gt = useGT();
  if (outcome === "not_confirmed") {
    return (
      <p role="status" className="rounded-md bg-warning-subtle px-2 py-1.5 text-xs text-warning">
        {gt`Invoyer did not confirm the task. Check Invoyer before creating it again.`}
      </p>
    );
  }
  return (
    <div
      role="status"
      className="flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-2 text-xs"
    >
      <span className="shrink-0 text-label-secondary">{gt`Task created`}</span>
      {code === null ? null : (
        <Link
          to="/tickets/$code"
          params={{ code }}
          className="shrink-0 rounded-sm font-mono font-medium text-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {code}
        </Link>
      )}
      <span className="min-w-0 grow truncate font-medium text-label-primary">{title}</span>
      {code === null ? null : (
        <TicketSessionButton
          code={code}
          coordinator={null}
          tone="primary"
          onDone={() => {}}
          // It was created a moment ago.
          finished={false}
        />
      )}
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
