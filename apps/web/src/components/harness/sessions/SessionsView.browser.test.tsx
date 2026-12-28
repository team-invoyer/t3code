import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { HarnessSessionAccount } from "@t3tools/contracts/harnessSessions";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { buildSessionGroups } from "./sessionsModel";
import { SessionsView } from "./SessionsView";

function shell(
  id: string,
  options: { readonly running?: boolean; readonly approval?: boolean; readonly parent?: string },
): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: `Session ${id}`,
    updatedAt: "2026-12-19T11:50:00.000Z",
    archivedAt: null,
    hasPendingApprovals: options.approval === true,
    hasPendingUserInput: false,
    runtime: options.running ? ({ status: "running" } as EnvironmentThreadShell["runtime"]) : null,
    lineage: {
      parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
      relationshipToParent: null,
      rootThreadId: ThreadId.make(options.parent ?? id),
    },
  };
  return thread as EnvironmentThreadShell;
}

const ACCOUNTS: ReadonlyArray<HarnessSessionAccount> = [
  { id: "main", label: "Main", reservedFor: null, fill: 0.88, status: "low" },
  { id: "acct-spare", label: "Spare", reservedFor: null, fill: 0.24, status: "usable" },
  { id: "acct-brc", label: "BRC", reservedFor: "BRC", fill: 0.1, status: "usable" },
];

describe("Sessions", () => {
  it("groups live sessions by the account they run on", async () => {
    const groups = buildSessionGroups(
      [
        shell("coordinator", { running: true }),
        shell("unit", { running: true, parent: "coordinator" }),
        shell("asks", { approval: true }),
        shell("idle", {}),
        shell("ghost", { running: true }),
      ],
      ACCOUNTS,
      [
        { threadId: "unit", accountId: "acct-spare", pinned: false },
        { threadId: "ghost", accountId: "acct-removed", pinned: false },
      ],
    );
    const onArchive = vi.fn(async () => {});
    await using screen = await render(
      <SessionsView
        groups={groups}
        ready={[]}
        now={Date.parse("2026-12-19T12:00:00.000Z")}
        onArchive={onArchive}
      />,
      { router: "/sessions" },
    );
    await expect.element(screen.getByText("Live 4")).toBeVisible();
    const byAccount = Object.fromEntries(
      [...screen.container.querySelectorAll("[data-harness-session-account]")].map((section) => [
        section.getAttribute("data-harness-session-account"),
        [...section.querySelectorAll("[data-harness-session-row]")].map((row) =>
          row.getAttribute("data-harness-session-row"),
        ),
      ]),
    );
    // Unplaced threads and placements on a removed account run on Main; idle and empty accounts hide.
    expect(byAccount).toEqual({
      main: ["env-a:coordinator", "env-a:asks", "env-a:ghost"],
      "acct-spare": ["env-a:unit"],
    });
    await expect.element(screen.getByText("88% · moves work at 98%")).toBeVisible();
    await expect.element(screen.getByText("Waits for your approval")).toBeVisible();
    await expect.element(screen.getByText("Unit")).toBeVisible();
  });

  it("names a session's Invoyer ticket, never another tracker's issue", () => {
    const github = { tracker: "github", key: "14", displayKey: "#14" } as ThreadIssueLink;
    const invoyer = {
      tracker: "invoyer",
      key: "KAS-042",
      displayKey: "KAS-042",
    } as ThreadIssueLink;
    const [main] = buildSessionGroups(
      [
        { ...shell("both", { running: true }), issues: [github, invoyer] },
        { ...shell("github", { running: true }), issues: [github] },
      ],
      ACCOUNTS,
      [],
    );
    expect(main?.rows.map((row) => row.ticket)).toEqual(["KAS-042", null]);
  });

  it("archives the ready sessions only on click", async () => {
    const onArchive = vi.fn(async () => {});
    const thread = { environmentId: EnvironmentId.make("env-a"), threadId: ThreadId.make("u0") };
    await using screen = await render(
      <SessionsView
        groups={[]}
        ready={[{ label: "KAS-042 U0", threads: [thread] }]}
        now={Date.parse("2026-12-19T12:00:00.000Z")}
        onArchive={onArchive}
      />,
      { router: "/sessions" },
    );
    await expect.element(screen.getByText("KAS-042 U0")).toBeVisible();
    expect(onArchive).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Archive 1" }));
    await vi.waitFor(() => expect(onArchive).toHaveBeenCalledWith([thread]));

    await userEvent.click(screen.getByText("Archived"));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/archived"));
  });
});
