import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState, type FormEvent } from "react";

import { ErrorLine, HarnessPage, PageHeading, PillButton } from "../tools/HarnessPage";
import { useHarnessRead, useHarnessSource } from "../tools/harnessSource";

const FIELD = "flex h-8 items-center gap-2 rounded-lg border px-2.5 text-harness-nav";

/** G3b: links an Invoyer project; the server names its folder, the owner never types a path. */
export function NewProjectScreen() {
  const gt = useGT();
  const navigate = useNavigate();
  const source = useHarnessSource();
  const [list] = useHarnessRead("projects", (read) => read.projects());
  const [projectId, setProjectId] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = list.status === "ready" ? list.data.projects : [];
  const chosen = rows.find((row) => row.invoyerProjectId === projectId) ?? null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (chosen === null) {
      setError(gt`Choose an Invoyer project.`);
      return;
    }
    if (chosen.linked) {
      setError(gt`${{ name: chosen.name }} is already linked to ${{ folder: chosen.folder }}.`);
      return;
    }
    setSending(true);
    setError(null);
    source.linkProject(chosen.invoyerProjectId).then(
      () => void navigate({ to: "/projects" }),
      (failure: Error) => {
        setSending(false);
        setError(failure.message);
      },
    );
  };

  return (
    <HarnessPage
      title={gt`New project`}
      subtitle={gt`Projects · link an Invoyer project, its folder is made for you`}
    >
      <PageHeading
        title={gt`New project`}
        description={
          list.status === "ready"
            ? gt`Pick an Invoyer project. Its folder under ${{ root: list.data.root }} is created or reused; sessions start there.`
            : undefined
        }
      />
      {list.status === "failed" ? <ErrorLine>{list.error.message}</ErrorLine> : null}
      <form className="flex w-130 flex-col gap-3" onSubmit={submit} noValidate>
        <div className="flex flex-col gap-1">
          <label
            htmlFor="harness-project-pick"
            className="text-xs font-medium text-label-secondary"
          >
            {gt`Invoyer project`}
          </label>
          <select
            id="harness-project-pick"
            className={`${FIELD} border-input bg-card text-label-primary outline-none focus:border-primary focus:ring-3 focus:ring-accent-subtle focus:ring-inset`}
            value={projectId ?? ""}
            onChange={(event) => {
              setError(null);
              setProjectId(event.target.value === "" ? null : Number(event.target.value));
            }}
          >
            <option value="">{gt`Choose a project`}</option>
            {rows.map((row) => (
              <option key={row.invoyerProjectId} value={row.invoyerProjectId} disabled={row.linked}>
                {row.linked ? gt`${{ name: row.name }} · ${{ folder: row.folder }}` : row.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-label-secondary">{gt`Name in Resolver`}</span>
          <div className={`${FIELD} border-input text-label-primary`}>{chosen?.name}</div>
          <p className="text-xs text-label-tertiary">{gt`Filled from Invoyer.`}</p>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-label-secondary">{gt`Folder`}</span>
          <div className={`${FIELD} border-border bg-muted`} aria-readonly="true">
            <svg
              aria-hidden="true"
              viewBox="0 0 18 18"
              className="size-3.5 shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinejoin="round"
            >
              <path d="M2 5.5C2 4.7 2.7 4 3.5 4H7L8.5 5.5H14.5C15.3 5.5 16 6.2 16 7V13C16 13.8 15.3 14.5 14.5 14.5H3.5C2.7 14.5 2 13.8 2 13V5.5Z" />
            </svg>
            <span className="grow font-mono text-xs text-label-primary">{chosen?.folder}</span>
            <span className="text-xs text-label-tertiary">{gt({
              context: "folder name made by the app",
            })`Generated`}</span>
          </div>
          <p className="text-xs text-label-secondary">
            {gt`Created if missing, reused if present. Root folder is set in Settings.`}
          </p>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <PillButton tone="primary" tall type="submit" disabled={sending}>
            {gt`Create project`}
          </PillButton>
          <Link to="/projects" className="text-xs font-medium text-label-secondary">
            {gt`Cancel`}
          </Link>
        </div>
      </form>
    </HarnessPage>
  );
}
