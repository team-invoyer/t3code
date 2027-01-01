import { SESSION_EMOJI } from "@t3tools/client-runtime/harness/session-emoji";
import type {
  HarnessProjectRepository,
  HarnessProjectRow,
} from "@t3tools/contracts/harnessProjects";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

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
import { steady } from "~/lib/steadyPresses";
import { cn } from "~/lib/utils";

import { NamedText } from "../NamedText";
import { SessionEmoji } from "../status/SessionEmoji";
import {
  Dot,
  ErrorLine,
  HarnessPage,
  HEAD_ROW,
  ListBox,
  Muted,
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
  const notLinked = projects.filter((row) => !row.linked).length;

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
      title={gt`Projects`}
      action={
        <TopBarAction
          onClick={() => void navigate({ to: "/projects/new" })}
        >{gt`New project`}</TopBarAction>
      }
    >
      <div className="flex min-w-0 grow flex-col gap-4">
        <div className="flex items-center gap-2 text-xs">
          <p className="grow text-label-secondary">
            {notLinked === 0 ? null : gt`${{ count: notLinked }} not linked`}
          </p>
          <button
            type="button"
            className="cursor-pointer font-medium text-accent-text"
            onClick={reload}
          >
            {gt`Refresh`}
          </button>
        </div>
        {list.status === "failed" ? <ErrorLine>{list.error.message}</ErrorLine> : null}
        {list.status === "loading" ? <Muted>{gt`Reading projects…`}</Muted> : null}
        {today.status === "failed" ? <ErrorLine>{today.error.message}</ErrorLine> : null}
        {list.status === "ready" ? (
          <ListBox>
            <div className={HEAD_ROW}>
              <span className="w-40 shrink-0 max-sm:w-20">{gt`Invoyer project`}</span>
              <span className="grow">{gt`Folder`}</span>
              <span className="w-27.5 shrink-0 max-sm:w-10">{gt`Today`}</span>
              <span className="w-18 shrink-0 max-sm:w-13 text-right">{gt`Sessions`}</span>
            </div>
            {projects.map((row) => {
              const isSelected = selected?.invoyerProjectId === row.invoyerProjectId;
              const count = planned(row).length;
              return (
                <div
                  key={row.invoyerProjectId}
                  className={cn(
                    ROW,
                    "h-auto min-h-9 py-2",
                    isSelected && "-mx-2 rounded-md border-b-0 bg-accent-subtle px-2",
                  )}
                >
                  <button
                    type="button"
                    className={cn(
                      "w-40 shrink-0 max-sm:w-20 cursor-pointer truncate text-left text-harness-nav outline-none focus-visible:underline",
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
                    <span className="min-w-0 grow font-mono text-xs wrap-anywhere text-label-primary">
                      {row.folder}
                    </span>
                  ) : (
                    <span className="min-w-0 grow text-xs wrap-anywhere text-label-tertiary">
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
                  <span className="w-27.5 shrink-0 max-sm:w-10 text-xs text-label-secondary">
                    {count === 0 ? null : count}
                  </span>
                  {row.linked ? (
                    <span className="flex w-18 shrink-0 items-baseline justify-end gap-2 max-sm:w-13 max-sm:flex-col max-sm:items-end max-sm:gap-0">
                      <span className="font-mono text-2xs text-label-secondary">
                        {row.runningSessions === 0 ? null : row.runningSessions}
                      </span>
                      {isSelected ? <UnlinkProject project={row} onUnlinked={reload} /> : null}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="w-18 shrink-0 max-sm:w-13 cursor-pointer text-right text-xs font-medium text-accent-text disabled:cursor-default disabled:text-label-tertiary"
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
          <SelectedProject
            key={selected.invoyerProjectId}
            project={selected}
            hasPlan={planned(selected).length > 0}
          >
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
                    {ticket.dailyStatusLabel?.trim().toLowerCase() === "planned"
                      ? null
                      : ticket.dailyStatusLabel}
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
          </SelectedProject>
        ) : null}
      </div>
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

/** The sessions at work in a linked project's folder. */
function useFolderSessions(project: HarnessProjectRow): ReadonlyArray<HarnessFolderSession> {
  const [sessions] = useHarnessRead(`folderSessions:${project.folder}`, (read) =>
    project.linked ? read.folderSessions(project.folder) : Promise.resolve([]),
  );
  return sessions.status === "ready" ? sessions.data : [];
}

/** What belongs to the marked row above it, which has its name. */
function SelectedProject(props: {
  readonly project: HarnessProjectRow;
  readonly hasPlan: boolean;
  /** The tickets of today's plan. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { hasPlan, project } = props;
  const running = useFolderSessions(project);
  return (
    <section aria-label={project.name} className="flex flex-col gap-2">
      {hasPlan ? <SectionHeading title={gt`Planned today`} /> : null}
      {hasPlan ? props.children : null}
      <NewRepositories
        // A list read anew counts over what this one was told.
        key={JSON.stringify(project.repositories ?? [])}
        project={project}
      />
      {running.length > 0 ? (
        <div className="flex flex-col gap-1 pt-2 text-xs">
          <p className="pb-1 text-2xs leading-3.5 font-semibold text-label-secondary">{gt`Sessions in this folder`}</p>
          {running.map((session) => (
            <div key={session.threadId} className="flex items-center gap-1.5">
              <SessionEmoji emoji={SESSION_EMOJI.working} />
              <span className="min-w-0 grow wrap-anywhere text-label-primary">{session.title}</span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * An agent can make one in the project's folder that pretends to be the real one, so it counts for
 * nothing until the owner adds what stands in its row.
 */
function NewRepositories({ project }: { readonly project: HarnessProjectRow }) {
  const gt = useGT();
  const source = useHarnessSource();
  const [told, setTold] = useState(project.repositories);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ readonly folder: string; readonly why: string } | null>(
    null,
  );
  const { invoyerProjectId } = project;
  const add = ({ folder, name, remote }: HarnessProjectRepository) => {
    setBusy(true);
    setRefused(null);
    source
      .addRepository({ invoyerProjectId, name, folder, remote })
      .then(({ repositories }) => setTold(repositories))
      .catch(async (failure: Error) => {
        setRefused({ folder, why: failure.message });
        // The reason stands over what is there by now.
        const now = await source.projects().catch(() => null);
        const row = now?.projects.find((other) => other.invoyerProjectId === invoyerProjectId);
        if (row !== undefined) setTold(row.repositories);
      })
      .then(() => setBusy(false));
  };
  const added = (told ?? []).filter(({ known }) => !known);
  if (added.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 pt-2 text-xs">
      <p
        id={`new-repositories-${invoyerProjectId}`}
        className="pb-1 text-2xs leading-3.5 font-semibold text-label-secondary"
      >{gt`New repositories`}</p>
      <ul aria-labelledby={`new-repositories-${invoyerProjectId}`} className="flex flex-col gap-2">
        {added.map((repository) => (
          <li key={repository.folder} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="flex min-w-0 grow basis-60 flex-wrap gap-x-3 font-mono wrap-anywhere">
              <span className="text-label-primary">
                <NamedText text={repository.name === "." ? repository.folder : repository.name} />
              </span>
              <span className="text-label-secondary">
                {repository.remote === null ? (
                  gt`No remote address`
                ) : (
                  <NamedText text={repository.remote} />
                )}
              </span>
            </p>
            <PillButton
              {...steady(`${repository.folder} ${repository.remote ?? ""}`)}
              tone="outline"
              disabled={busy}
              onClick={() => add(repository)}
            >
              {gt({ context: "verb, adds a repository to a project" })`Add`}
            </PillButton>
            {refused?.folder === repository.folder ? (
              <div className="w-full">
                <ErrorLine>
                  <NamedText text={refused.why} />
                </ErrorLine>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * In the project's own row, as Link is. G3c: unlinking stops the folder's sessions, so it asks
 * first; Cancel changes nothing.
 */
function UnlinkProject(props: {
  readonly project: HarnessProjectRow;
  readonly onUnlinked: () => void;
}) {
  const gt = useGT();
  const source = useHarnessSource();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { project } = props;
  const sessions = useFolderSessions(project);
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
      <button
        type="button"
        className="cursor-pointer text-xs font-medium text-destructive"
        onClick={() => setOpen(true)}
      >
        {gt({ context: "verb, unlinks a project" })`Unlink`}
      </button>
      <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Unlink ${{ name: project.name }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {count === 0
                ? gt`The folder stays on disk.`
                : gt`${plural({ count }, { one: part`${{ count }} session running in ${{ folder: project.folder }} will be stopped. Its branch and commits stay.`, other: part`${{ count }} sessions running in ${{ folder: project.folder }} will be stopped. Their branches and commits stay.` })}`}
            </AlertDialogDescription>
            {count > 0 ? (
              <ul className="flex flex-col rounded-md bg-muted px-2 text-xs">
                {sessions.map((session) => (
                  <li key={session.threadId} className="flex min-h-7 items-center gap-2 py-1">
                    <SessionEmoji emoji={SESSION_EMOJI.working} />
                    <span className="min-w-0 grow basis-1/2 wrap-anywhere text-label-primary">
                      {session.title}
                    </span>
                    {session.branch ? (
                      <span className="min-w-0 font-mono text-2xs wrap-anywhere text-label-secondary">
                        {session.branch}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {count === 0 ? null : (
              <p className="text-xs text-label-secondary">{gt`The folder stays on disk.`}</p>
            )}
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
                    <span className="min-w-0 grow font-mono wrap-anywhere text-label-primary">
                      {choice.folder}
                    </span>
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
