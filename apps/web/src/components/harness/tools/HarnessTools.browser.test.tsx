import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import type { ReactNode } from "react";

import "~/index.css";

import { render } from "../../../../test/render";
import { expectTimeFormatFollowed } from "../../../../test/timeFormat";
import { NewSessionScreen } from "../new-session/NewSessionScreen";
import { NewTaskScreen } from "../new-session/NewTaskScreen";
import { ProjectsScreen } from "../projects/ProjectsScreen";
import { ArchivedScreen, groupArchivedByTicket } from "./ArchivedScreen";
import { ClientDraftsScreen } from "./ClientDraftsScreen";
import { HarnessSourceError, HarnessSourceProvider, type HarnessSource } from "./harnessSource";
import { mockHarnessSource } from "./mockHarnessSource";
import { RunPreviewScreen } from "./RunPreviewScreen";
import { ScheduledScreen } from "./ScheduledScreen";
import { UnitsBoardScreen } from "./UnitsBoardScreen";

function withSource(overrides: Partial<HarnessSource>, node: ReactNode) {
  const source: HarnessSource = { ...mockHarnessSource, ...overrides };
  return <HarnessSourceProvider source={source}>{node}</HarnessSourceProvider>;
}

describe("Resolver tool screens", () => {
  it("refuses a new session for anything but a task code", async () => {
    const sessionPreview = vi.fn(mockHarnessSource.sessionPreview);
    const continueSession = vi.fn(mockHarnessSource.continueSession);
    await using _screen = await render(
      withSource({ sessionPreview, continueSession }, <NewSessionScreen />),
    );
    const field = page.getByLabelText("Task code");

    await userEvent.type(field, "fix the checkout{Enter}");
    await expect
      .element(page.getByRole("alert").getByText("That is not a task code.", { exact: false }))
      .toBeVisible();
    expect(sessionPreview).not.toHaveBeenCalled();

    await userEvent.clear(field);
    await userEvent.type(field, "kas-042{Enter}");
    await expect.element(page.getByRole("region", { name: "Session preview" })).toBeVisible();
    expect(sessionPreview).toHaveBeenCalledWith("KAS-042");
    expect(continueSession).not.toHaveBeenCalled();

    await userEvent.click(page.getByRole("button", { name: "Start", exact: true }));
    await vi.waitFor(() => expect(continueSession).toHaveBeenCalledWith("KAS-042"));
  });

  it("says it reads the projects and the plan, and counts neither before they are there", async () => {
    const answer = Promise.withResolvers<void>();
    const plan = Promise.withResolvers<void>();
    const projects = () => answer.promise.then(mockHarnessSource.projects);
    const today = (date: string) => plan.promise.then(() => mockHarnessSource.today(date));
    await using screen = await render(withSource({ projects, today }, <ProjectsScreen />));
    await expect.element(page.getByText("Reading projects…")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/\d+ (not )?linked/u);

    answer.resolve();
    await expect.element(page.getByText(/^[1-9]\d* linked/u)).toBeInTheDocument();
    await expect.element(page.getByText("Reading projects…")).not.toBeInTheDocument();
    expect(screen.container.textContent).not.toMatch(/none planned|No tasks planned/u);

    plan.resolve();
    await expect.element(page.getByText(/^(none|\d+) planned$/u).first()).toBeVisible();
  });

  it("counts no projects when they could not be read", async () => {
    const projects = () =>
      Promise.reject(new HarnessSourceError("unexpected", "Invoyer did not answer."));
    await using screen = await render(withSource({ projects }, <ProjectsScreen />));
    await expect.element(page.getByText("Invoyer did not answer.")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/\d+ (not )?linked/u);
  });

  it("asks before unlinking a project and stops its sessions only on confirm", async () => {
    const unlinkProject = vi.fn(mockHarnessSource.unlinkProject);
    await using _screen = await render(withSource({ unlinkProject }, <ProjectsScreen />));

    await userEvent.click(page.getByRole("button", { name: "Unlink", exact: true }));
    const dialog = page.getByRole("alertdialog");
    await expect
      .element(
        dialog.getByText("2 sessions running in ~/Code/kasdar will be stopped.", { exact: false }),
      )
      .toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(unlinkProject).not.toHaveBeenCalled();

    await userEvent.click(page.getByRole("button", { name: "Unlink", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Stop sessions and unlink" }));
    await vi.waitFor(() => expect(unlinkProject).toHaveBeenCalledWith(41));
    expect(unlinkProject).toHaveBeenCalledTimes(1);
  });

  it("names the folder before linking and sends the folder picked by click", async () => {
    const linkProject = vi.fn(mockHarnessSource.linkProject);
    await using _screen = await render(withSource({ linkProject }, <ProjectsScreen />));

    await expect.element(page.getByText("new", { exact: true })).toBeVisible();
    await expect.element(page.getByText("existing", { exact: true })).toBeVisible();
    const rowLinks = page.getByRole("button", { name: "Link", exact: true });

    await userEvent.click(rowLinks.nth(0));
    const dialog = page.getByRole("alertdialog");
    await expect
      .element(dialog.getByText("A new folder ~/Code/nordpresta is made for it."))
      .toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(linkProject).not.toHaveBeenCalled();

    await userEvent.click(rowLinks.nth(1));
    await expect.element(dialog.getByText("~/Code/webstrum", { exact: true })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /webstrum-site-2/u }));
    await userEvent.click(dialog.getByRole("button", { name: "Link", exact: true }));
    await vi.waitFor(() => expect(linkProject).toHaveBeenCalledWith(3, "~/Code/webstrum-site-2"));
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("keeps a refused link in the dialog with its reason and reloads the list", async () => {
    const projects = vi.fn(mockHarnessSource.projects);
    const linkProject = vi.fn(() =>
      Promise.reject(new HarnessSourceError("invalid", "That folder is not offered.")),
    );
    await using _screen = await render(withSource({ projects, linkProject }, <ProjectsScreen />));

    await userEvent.click(page.getByRole("button", { name: "Link", exact: true }).nth(0));
    const dialog = page.getByRole("alertdialog");
    const loads = projects.mock.calls.length;
    let finishReload = () => {};
    projects.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishReload = resolve));
      return mockHarnessSource.projects();
    });
    await userEvent.click(dialog.getByRole("button", { name: "Link", exact: true }));
    expect(linkProject).toHaveBeenCalledWith(12, "~/Code/nordpresta");
    await vi.waitFor(() => expect(projects.mock.calls.length).toBeGreaterThan(loads));
    // While the list reloads the dialog stays open with the reason, and after it too.
    await expect.element(dialog.getByText("That folder is not offered.")).toBeVisible();
    finishReload();
    await expect.element(page.getByText("existing", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("That folder is not offered.")).toBeVisible();
  });

  it("disables Link for a project that gives no folder", async () => {
    const linkProject = vi.fn(mockHarnessSource.linkProject);
    const projects = () =>
      Promise.resolve({
        root: "~/Code",
        projects: [
          {
            invoyerProjectId: 7,
            name: "...",
            folder: "",
            linked: false,
            runningSessions: 0,
            choices: [],
          },
        ],
      });
    await using _screen = await render(withSource({ projects, linkProject }, <ProjectsScreen />));
    const link = page.getByRole("button", { name: "Link", exact: true });
    await expect.element(link).toBeDisabled();
    await expect.element(page.getByText("new", { exact: true })).not.toBeInTheDocument();
    expect(linkProject).not.toHaveBeenCalled();
  });

  it("posts a client draft only on Approve and post, with the owner's edit", async () => {
    const approveDraft = vi.fn(mockHarnessSource.approveDraft);
    const discardDraft = vi.fn(mockHarnessSource.discardDraft);
    await using _screen = await render(
      withSource({ approveDraft, discardDraft }, <ClientDraftsScreen />),
    );
    const card = page.getByRole("article", { name: "Draft for BRC-2497" });
    await expect.element(card).toBeVisible();
    expect(approveDraft).not.toHaveBeenCalled();

    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    await userEvent.fill(card.getByLabelText("Draft text"), "Labas, Loreta. Viskas veikia.");
    expect(approveDraft).not.toHaveBeenCalled();
    await userEvent.click(card.getByRole("button", { name: "Approve and post" }));
    await vi.waitFor(() =>
      expect(approveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ id: "d1", seen: "draft-seen-d1" }),
        "Labas, Loreta. Viskas veikia.",
      ),
    );
    expect(discardDraft).not.toHaveBeenCalled();

    // A draft whose last post Invoyer did not confirm says so before anything is clicked.
    const unconfirmed = page.getByRole("article", { name: "Draft for GRD-008" });
    await expect
      .element(
        unconfirmed.getByText("Invoyer did not confirm the last write. Check Invoyer first."),
      )
      .toBeVisible();
    await userEvent.click(unconfirmed.getByRole("button", { name: "Discard" }));
    await vi.waitFor(() =>
      expect(discardDraft).toHaveBeenCalledWith(
        expect.objectContaining({ id: "d2", seen: "draft-seen-d2" }),
      ),
    );
  });

  it("switches a scheduled task on only on the owner's click and shows an edited one as switched off", async () => {
    const scheduledApprove = vi.fn(mockHarnessSource.scheduledApprove);
    await using screen = await render(withSource({ scheduledApprove }, <ScheduledScreen />));
    await expect.element(page.getByText("Weekly testing of checkout")).toBeVisible();

    const edited = screen.container.querySelector('[data-scheduled-state="switchedOff"]');
    expect(edited?.textContent).toContain("Switched off: text changed");
    expect(edited?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
    expect(scheduledApprove).not.toHaveBeenCalled();

    const waiting = page.getByRole("button", { name: "Show all" }).nth(1);
    await userEvent.click(waiting);
    await userEvent.click(page.getByRole("button", { name: "Approve and switch on" }));
    await vi.waitFor(() =>
      expect(scheduledApprove).toHaveBeenCalledWith({
        taskId: "s2",
        code: "KAS-042",
        seen: "9c41e0a2",
      }),
    );
  });

  it("never makes a subtask under a parent the field no longer names", async () => {
    const createSubtask = vi.fn(mockHarnessSource.createSubtask);
    const ticket = async (code: string) => ({
      ...(await mockHarnessSource.ticket("KAS-042")),
      code,
      title: `Parent ${code}`,
    });
    await using _screen = await render(withSource({ createSubtask, ticket }, <NewTaskScreen />));
    await userEvent.fill(page.getByLabelText("Title"), "Cart totals");
    const parent = page.getByLabelText("Parent task code (optional)");
    await userEvent.fill(parent, "KAS-1");
    await userEvent.tab();
    await expect.element(page.getByText(/^Parent KAS-1 ·/)).toBeVisible();

    // Enter sends the form before the field loses focus and the new code is looked up.
    await userEvent.fill(parent, "KAS-2");
    await expect.element(page.getByText(/^Parent KAS-1 ·/)).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Check the parent task code first.")).toBeVisible();
    expect(createSubtask).not.toHaveBeenCalled();

    await userEvent.tab();
    await expect.element(page.getByText(/^Parent KAS-2 ·/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Create in Invoyer" }));
    await vi.waitFor(() => expect(createSubtask).toHaveBeenCalledOnce());
    expect(createSubtask.mock.calls[0]![0]).toMatchObject({ parentCode: "KAS-2" });
  });

  it("shows a unit's repository beside its branch on the board, and nothing without", async () => {
    const unit = { branch: "unit/one", note: "x" } as const;
    const board = () =>
      Promise.resolve([
        {
          ticket: "ACME-7",
          coordinatorThreadId: "thread-acme",
          units: [
            { ...unit, id: "u1", title: "U1", column: "working", repository: "shop-admin" },
            { ...unit, id: "u2", title: "U2", column: "merged", repository: "shop-site" },
            { ...unit, id: "u3", title: "U3", column: "done" },
          ],
        } as const,
      ]);
    await using screen = await render(withSource({ board }, <UnitsBoardScreen />));
    await expect.element(page.getByText("shop-admin · unit/one")).toBeVisible();
    await expect.element(page.getByText("shop-site · unit/one")).toBeVisible();
    const places = [...screen.container.querySelectorAll("p.font-mono")];
    expect(places.map((place) => place.textContent)).toEqual([
      "shop-admin · unit/one",
      "unit/one",
      "shop-site · unit/one",
    ]);
  });

  it("groups archived sessions by task, and lists those without one after them", async () => {
    const groups = groupArchivedByTicket(await mockHarnessSource.archived());
    expect(groups.map((group) => group.ticketCode)).toEqual(["BRC-2497", "NORD-118"]);

    const unarchive = vi.fn(async () => {});
    await using screen = await render(withSource({ unarchive }, <ArchivedScreen />));
    const section = page.getByRole("region", { name: "No ticket" });
    await expect.element(section.getByText("Scratch notes")).toBeVisible();
    expect(
      [...screen.container.querySelectorAll("section")].map((group) =>
        group.getAttribute("aria-label"),
      ),
    ).toEqual(["BRC-2497", "NORD-118", "No ticket", "Old Harness"]);
    // They share no task, so one click must not bring all of them back.
    expect(section.getByRole("button", { name: "Unarchive task" }).elements()).toHaveLength(0);
    await expect.element(page.getByText("2 tasks · 4 sessions")).toBeVisible();

    await userEvent.click(section.getByRole("button", { name: "Unarchive" }));
    expect(unarchive).toHaveBeenCalledExactlyOnceWith(["a4"]);
  });

  it("has no group for sessions without a ticket when every archived one has a ticket", async () => {
    const archived = async () =>
      (await mockHarnessSource.archived()).filter((thread) => thread.ticketCode !== null);
    await using screen = await render(withSource({ archived }, <ArchivedScreen />));
    await expect.element(page.getByText("2 tasks · 3 sessions")).toBeVisible();
    expect(screen.container.textContent).not.toContain("No ticket");
  });

  it("shows archived sessions without a ticket newest first, fifty at a time", async () => {
    const day = (n: number) => new Date(Date.UTC(2026, 8, n)).toISOString();
    const archived = async () =>
      Array.from({ length: 60 }, (_, n) => ({
        threadId: `t${n}`,
        title: `Chat ${n}`,
        ticketCode: null,
        ticketTitle: null,
        archivedAt: day(n + 1),
      }));
    await using _screen = await render(withSource({ archived }, <ArchivedScreen />));
    const section = page.getByRole("region", { name: "No ticket" });
    await expect.element(section.getByText("Chat 59", { exact: true })).toBeVisible();
    const rows = () => section.getByRole("button", { name: "Unarchive" }).elements();
    expect(rows()).toHaveLength(50);
    await expect.element(section.getByText("60 sessions")).toBeVisible();
    expect(section.getByText("Chat 9", { exact: true }).elements()).toHaveLength(0);

    await userEvent.click(section.getByRole("button", { name: "Show more" }));
    await expect.element(section.getByText("Chat 0", { exact: true })).toBeVisible();
    expect(rows()).toHaveLength(60);
    await expect
      .element(section.getByRole("button", { name: "Show more" }))
      .not.toBeInTheDocument();
  });

  it("lists old Harness sessions read-only, a page at a time", async () => {
    const oldHarnessArchive = vi.fn(async (cursor: number | null) =>
      cursor === null
        ? {
            sessions: [
              {
                oldId: 9,
                ticketCode: "ABC-9",
                title: "Old checkout",
                state: 6,
                createdAt: "2026-12-09",
              },
            ],
            nextCursor: 9,
            total: 2,
          }
        : {
            sessions: [
              { oldId: 3, ticketCode: null, title: "Old notes", state: 7, createdAt: null },
            ],
            nextCursor: null,
            total: 2,
          },
    );
    await using _screen = await render(withSource({ oldHarnessArchive }, <ArchivedScreen />));
    const section = page.getByRole("region", { name: "Old Harness" });
    await expect.element(section.getByText("Old checkout")).toBeVisible();
    await expect.element(section.getByText("Old notes")).not.toBeInTheDocument();
    expect(section.getByRole("button", { name: "Unarchive" }).elements()).toHaveLength(0);

    await userEvent.click(section.getByRole("button", { name: "Show more" }));
    await expect.element(section.getByText("Old notes")).toBeVisible();
    expect(oldHarnessArchive).toHaveBeenLastCalledWith(9);
    await expect
      .element(section.getByRole("button", { name: "Show more" }))
      .not.toBeInTheDocument();
  });

  it("says when nothing came from old Harness", async () => {
    await using _screen = await render(
      withSource(
        { oldHarnessArchive: async () => ({ sessions: [], nextCursor: null, total: 0 }) },
        <ArchivedScreen />,
      ),
    );
    const section = page.getByRole("region", { name: "Old Harness" });
    await expect.element(section.getByText("Nothing was imported from old Harness.")).toBeVisible();
  });

  it("starts and stops commands only on click, and says when Mailpit is down", async () => {
    const startRun = vi.fn(async () => {});
    const stopRun = vi.fn(async () => {});
    const list = await mockHarnessSource.runCommands();
    await using _screen = await render(
      withSource(
        {
          startRun,
          stopRun,
          runCommands: async () => ({
            ...list,
            environment: { ...list.environment, mailCount: null },
          }),
        },
        <RunPreviewScreen />,
      ),
    );
    await expect.element(page.getByText("Mailpit is not reachable")).toBeVisible();
    await expect.element(page.getByText("ended with code 101")).toBeVisible();
    expect(startRun).not.toHaveBeenCalled();
    expect(stopRun).not.toHaveBeenCalled();

    await userEvent.click(page.getByRole("button", { name: "Stop" }).first());
    await vi.waitFor(() => expect(stopRun).toHaveBeenCalledWith("c1"));
    await userEvent.click(page.getByRole("button", { name: "Start" }));
    await vi.waitFor(() => expect(startRun).toHaveBeenCalledWith("c3"));
  });

  it("shows the next run of a scheduled task in the chosen time format", () =>
    expectTimeFormatFollowed(async () => {
      await using screen = await render(withSource({}, <ScheduledScreen />));
      await expect.element(page.getByText("Weekly testing of checkout")).toBeVisible();
      return screen.container.querySelector("[data-scheduled-next-run]")?.textContent;
    }));

  it("says since when a command runs in the chosen time format", () =>
    expectTimeFormatFollowed(async () => {
      await using _screen = await render(withSource({}, <RunPreviewScreen />));
      const since = page.getByText(/running since/).first();
      await expect.element(since).toBeVisible();
      return since.element().textContent;
    }));
});
