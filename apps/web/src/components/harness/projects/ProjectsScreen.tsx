import type { HarnessProjectRow } from "@t3tools/contracts/harnessProjects";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import {
  Dot,
  ErrorLine,
  HarnessPage,
  HEAD_ROW,
  ListBox,
  Muted,
  PageHeading,
  PillButton,
  ROW,
  SectionHeading,
  TopBarAction,
} from "../tools/HarnessPage";
import {
  type HarnessFolderSession,
  todayIsoDate,
  useHarnessRead,
  useHarnessSource,
} from "../tools/harnessSource";

/** G3: Invoyer projects, each in its own folder: an existing repo folder or one made under the root. */
export function ProjectsScreen() {
  const gt = useGT();
  const navigate = useNavigate();
  const [list, reload] = useHarnessRead("projects", (read) => read.projects());
  const [today] = useHarnessRead(`today:${todayIsoDate()}`, (read) => read.today(todayIsoDate()));
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const projects = list.status === "ready" ? list.data.projects : [];
  const selected =
    projects.find((row) => row.invoyerProjectId === selectedId) ??
    projects.find((row) => row.linked) ??
    null;
  const planned = (row: HarnessProjectRow) =>
    today.status === "ready"
      ? today.data.filter((ticket) => ticket.project?.id === row.invoyerProjectId)
      : [];
  const linkedCount = projects.filter((row) => row.linked).length;

  // Each Link click opens a fresh dialog (`opened` keys it), so no pick or error carries over.
  const [linkRequest, setLinkRequest] = useState<{ id: number; opened: number } | null>(null);
  // The dialog reads the last ready list, so a reload after a refusal does not close it.
  const [lastProjects, setLastProjects] = useState(projects);
  if (list.status === "ready" && lastProjects !== list.data.projects) {
    setLastProjects(list.data.projects);
  }
  const linking =
    lastProjects.find((row) => row.invoyerProjectId === linkRequest?.id && !row.linked) ?? null;

  return (
    <HarnessPage
      bare
      title={gt`Projects`}
      subtitle={
        list.status === "ready"
          ? gt`Invoyer projects, each in its own folder under ${{ root: list.data.root }}`
          : undefined
      }
      action={
        <TopBarAction
          onClick={() => void navigate({ to: "/projects/new" })}
        >{gt`New project`}</TopBarAction>
      }
    >
      <div className="flex min-w-0 grow flex-col gap-4 px-6 py-5">
        <PageHeading
          title={gt`Projects`}
          description={
            list.status === "ready"
              ? gt`${{ linked: linkedCount }} linked · ${{ notLinked: projects.length - linkedCount }} not linked · each Invoyer project gets one folder`
              : undefined
          }
        />
        {list.status === "failed" ? <ErrorLine>{list.error.message}</ErrorLine> : null}
        {list.status === "loading" ? <Muted>{gt`Reading projects…`}</Muted> : null}
        {today.status === "failed" ? <ErrorLine>{today.error.message}</ErrorLine> : null}
        {list.status === "ready" ? (
          <ListBox>
            <div className={HEAD_ROW}>
              <span className="w-40 shrink-0">{gt`Invoyer project`}</span>
              <span className="grow">{gt`Folder`}</span>
              <span className="w-27.5 shrink-0">{gt`Today`}</span>
              <span className="w-18 shrink-0 text-right">{gt`Sessions`}</span>
            </div>
            {projects.map((row) => {
              const isSelected = selected?.invoyerProjectId === row.invoyerProjectId;
              const count = planned(row).length;
              return (
                <div
                  key={row.invoyerProjectId}
                  className={cn(
                    ROW,
                    isSelected && "-mx-2 rounded-md border-b-0 bg-accent-subtle px-2",
                  )}
                >
                  <button
                    type="button"
                    className={cn(
                      "w-40 shrink-0 cursor-pointer truncate text-left text-harness-nav outline-none focus-visible:underline",
                      isSelected
                        ? "font-semibold text-accent-text"
                        : row.linked
                          ? "text-label-primary"
                          : "text-label-secondary",
                    )}
                    onClick={() => setSelectedId(row.invoyerProjectId)}
                  >
                    {row.name}
                  </button>
                  {row.linked ? (
                    <span className="grow font-mono text-xs text-label-primary">{row.folder}</span>
                  ) : (
                    <span className="grow text-xs text-label-tertiary">
                      <span className="font-mono">{row.folder}</span>
                      {row.choices.length > 0 ? (
                        <>
                          {" · "}
                          <span>
                            {row.choices[0]?.existing
                              ? gt({ context: "folder already on disk" })`existing`
                              : gt({ context: "folder made on Link" })`new`}
                          </span>
                        </>
                      ) : null}
                    </span>
                  )}
                  <span className="w-27.5 shrink-0 text-xs text-label-secondary">
                    {today.status !== "ready"
                      ? null
                      : count === 0
                        ? gt`none planned`
                        : gt`${{ count }} planned`}
                  </span>
                  {row.linked ? (
                    <span className="w-18 shrink-0 text-right font-mono text-2xs text-label-secondary">
                      {row.runningSessions}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="w-18 shrink-0 cursor-pointer text-right text-xs font-medium text-accent-text disabled:cursor-default disabled:text-label-tertiary"
                      disabled={row.choices.length === 0}
                      onClick={() =>
                        setLinkRequest((last) => ({
                          id: row.invoyerProjectId,
                          opened: (last?.opened ?? 0) + 1,
                        }))
                      }
                    >
                      {gt({ context: "verb, links a project to its folder" })`Link`}
                    </button>
                  )}
                </div>
              );
            })}
          </ListBox>
        ) : null}
        {selected ? (
          <div className="flex flex-col gap-2">
            <SectionHeading
              title={gt`${{ name: selected.name }} · planned today`}
              end={
                <button
                  type="button"
                  className="cursor-pointer text-xs font-medium text-accent-text"
                  onClick={reload}
                >
                  {gt`Refresh`}
                </button>
              }
            />
            {today.status !== "ready" ? null : planned(selected).length === 0 ? (
              <Muted>{gt`No tasks planned today.`}</Muted>
            ) : (
              <ListBox>
                {planned(selected).map((ticket) => (
                  <div key={ticket.code} className={ROW}>
                    <Dot tone={ticket.finished ? "success" : "muted"} />
                    <span
                      className={cn(
                        "w-22 shrink-0 font-mono text-xs font-medium",
                        ticket.finished ? "text-label-tertiary" : "text-accent-text",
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
                    <span className="w-14 shrink-0 text-2xs text-label-secondary">
                      {ticket.severityLabel}
                    </span>
                    <span
                      className={cn(
                        "w-32.5 shrink-0 text-xs",
                        ticket.stage === 13 ? "text-destructive" : "text-label-secondary",
                      )}
                    >
                      {ticket.stage} {ticket.stageLabel}
                    </span>
                    <span className="w-16 shrink-0 text-2xs text-label-tertiary">
                      {ticket.dailyStatusLabel}
                    </span>
                    <span className="w-14 shrink-0">
                      {ticket.finished ? null : (
                        <PillButton
                          tone="outline"
                          className="w-14"
                          onClick={() =>
                            void navigate({ to: "/new-session", search: { code: ticket.code } })
                          }
                        >
                          {gt({ context: "verb, opens a task" })`Open`}
                        </PillButton>
                      )}
                    </span>
                  </div>
                ))}
              </ListBox>
            )}
          </div>
        ) : null}
      </div>
      {selected?.linked ? (
        <ProjectRail key={selected.invoyerProjectId} project={selected} onUnlinked={reload} />
      ) : null}
      <LinkProject
        key={linkRequest?.opened ?? 0}
        project={linking}
        onClose={() => setLinkRequest(null)}
        onLinked={() => {
          setLinkRequest(null);
          reload();
        }}
        onRefused={reload}
      />
    </HarnessPage>
  );
}

function ProjectRail(props: {
  readonly project: HarnessProjectRow;
  readonly onUnlinked: () => void;
}) {
  const gt = useGT();
  const { project } = props;
  const [sessions] = useHarnessRead(`folderSessions:${project.folder}`, (read) =>
    read.folderSessions(project.folder),
  );
  return (
    <aside
      className="flex w-75 shrink-0 flex-col gap-3 border-l border-border p-4"
      aria-label={gt`Project`}
    >
      <p className="text-2xs leading-3.5 font-semibold text-label-secondary">{gt`Project`}</p>
      <div className="flex flex-col gap-1 border-b border-border pb-3 text-xs">
        <p className="pb-1 text-harness-nav font-semibold text-label-primary">{project.name}</p>
        <div className="flex">
          <span className="grow text-label-secondary">{gt`Invoyer project`}</span>
          <span className="font-mono text-2xs leading-4 text-label-primary">
            #{project.invoyerProjectId}
          </span>
        </div>
        <div className="flex">
          <span className="grow text-label-secondary">{gt`Folder`}</span>
          <span className="font-mono text-2xs leading-4 text-label-primary">{project.folder}</span>
        </div>
        <div className="flex pt-1">
          <UnlinkProject
            project={project}
            sessions={sessions.status === "ready" ? sessions.data : []}
            onUnlinked={props.onUnlinked}
          />
        </div>
      </div>
      <div className="flex flex-col gap-1 text-xs">
        <p className="pb-1 text-2xs leading-3.5 font-semibold text-label-secondary">{gt`Sessions in this folder`}</p>
        {sessions.status === "ready" && sessions.data.length === 0 ? (
          <p className="text-label-secondary">{gt`No session runs here.`}</p>
        ) : null}
        {sessions.status === "ready"
          ? sessions.data.map((session) => (
              <div key={session.threadId} className="flex items-center gap-1.5">
                <Dot tone="primary" />
                <span className="grow text-label-primary">{session.title}</span>
                <span className="font-mono text-2xs text-label-secondary">{gt({
                  context: "session state",
                })`working`}</span>
              </div>
            ))
          : null}
        <p className="text-label-secondary">{gt`Units in their own worktree run in parallel.`}</p>
      </div>
    </aside>
  );
}

/** G3c: unlinking stops the folder's sessions, so it asks first; Cancel changes nothing. */
function UnlinkProject(props: {
  readonly project: HarnessProjectRow;
  readonly sessions: ReadonlyArray<HarnessFolderSession>;
  readonly onUnlinked: () => void;
}) {
  const gt = useGT();
  const source = useHarnessSource();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { project, sessions } = props;
  const count = sessions.length;

  const confirm = () => {
    setBusy(true);
    setError(null);
    source.unlinkProject(project.invoyerProjectId).then(
      () => {
        setBusy(false);
        setOpen(false);
        props.onUnlinked();
      },
      (failure: Error) => {
        setBusy(false);
        setError(failure.message);
      },
    );
  };

  return (
    <>
      <PillButton tone="destructive" onClick={() => setOpen(true)}>
        {gt({ context: "verb, unlinks a project" })`Unlink`}
      </PillButton>
      <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Unlink ${{ name: project.name }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {count === 0
                ? gt`No session runs in ${{ folder: project.folder }}.`
                : gt`${{ count }} sessions running in ${{ folder: project.folder }} will be stopped. Their branches and commits stay.`}
            </AlertDialogDescription>
            {count > 0 ? (
              <ul className="flex flex-col rounded-md bg-muted px-2 text-xs">
                {sessions.map((session) => (
                  <li key={session.threadId} className="flex h-7 items-center gap-2">
                    <Dot tone="primary" />
                    <span className="grow text-label-primary">{session.title}</span>
                    {session.branch ? (
                      <span className="font-mono text-2xs text-label-secondary">
                        {session.branch}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-xs text-label-secondary">
              {gt`The folder stays on disk. Link ${{ name: project.name }} again to pick it back up.`}
            </p>
            {error ? <ErrorLine>{error}</ErrorLine> : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />} disabled={busy}>
              {gt`Cancel`}
            </AlertDialogClose>
            <Button variant="destructive" onClick={confirm} disabled={busy}>
              {count === 0 ? gt`Unlink` : gt`Stop sessions and unlink`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * Link names the folder before anything is made: several offered folders are picked by click,
 * never typed. A refusal stays in the dialog and reloads the list, whose choices may have moved.
 */
function LinkProject(props: {
  readonly project: HarnessProjectRow | null;
  readonly onClose: () => void;
  readonly onLinked: () => void;
  readonly onRefused: () => void;
}) {
  const gt = useGT();
  const source = useHarnessSource();
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { project } = props;
  const choices = project?.choices ?? [];
  // A pick the reloaded list no longer offers selects nothing rather than the default.
  const chosen =
    picked === null
      ? (choices[0] ?? null)
      : (choices.find((choice) => choice.folder === picked) ?? null);

  const close = () => {
    if (!busy) props.onClose();
  };
  const confirm = () => {
    if (project === null) return;
    setBusy(true);
    setError(null);
    source.linkProject(project.invoyerProjectId, chosen?.folder).then(
      () => {
        setBusy(false);
        props.onLinked();
      },
      (failure: Error) => {
        setBusy(false);
        setError(failure.message);
        props.onRefused();
      },
    );
  };

  return (
    <AlertDialog open={project !== null} onOpenChange={(next) => !next && close()}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt`Link ${{ name: project?.name ?? "" }}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {choices.length > 1
              ? gt`Pick the folder this project works in.`
              : chosen?.existing
                ? gt`It works in the existing folder ${{ folder: chosen.folder }}.`
                : gt`A new folder ${{ folder: chosen?.folder ?? "" }} is made for it.`}
          </AlertDialogDescription>
          {choices.length > 1 ? (
            <ul className="flex flex-col gap-1" aria-label={gt`Folders`}>
              {choices.map((choice) => (
                <li key={choice.folder}>
                  <button
                    type="button"
                    aria-pressed={choice.folder === chosen?.folder}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                      choice.folder === chosen?.folder ? "bg-accent-subtle" : "bg-muted",
                    )}
                    onClick={() => setPicked(choice.folder)}
                    disabled={busy}
                  >
                    <span className="grow font-mono text-label-primary">{choice.folder}</span>
                    <span className="text-2xs text-label-secondary">
                      {choice.existing
                        ? gt({ context: "folder already on disk" })`existing`
                        : gt({ context: "folder made on Link" })`new`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {error ? <ErrorLine>{error}</ErrorLine> : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />} disabled={busy}>
            {gt`Cancel`}
          </AlertDialogClose>
          <Button onClick={confirm} disabled={busy || chosen === null}>
            {gt({ context: "verb, links a project to its folder" })`Link`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
