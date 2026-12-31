import { RegistryContext } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import type { ReactNode } from "react";

import "~/index.css";

import { steadyPresses } from "~/lib/steadyPresses";

import { act, render } from "../../../../test/render";
import { expectTimeFormatFollowed } from "../../../../test/timeFormat";
import { NewSessionScreen } from "../new-session/NewSessionScreen";
import { NewTaskScreen } from "../new-session/NewTaskScreen";
import { ProjectsScreen } from "../projects/ProjectsScreen";
import { ArchivedScreen, groupArchivedByTicket } from "./ArchivedScreen";
import { ClientDraftsScreen } from "./ClientDraftsScreen";
import { HarnessSourceError, HarnessSourceProvider, type HarnessSource } from "./harnessSource";
import { mockHarnessSource } from "../../../../test/harnessSource";
import { RunPreviewScreen } from "./RunPreviewScreen";
import { ScheduledScreen } from "./ScheduledScreen";
import { UnitsBoardScreen } from "./UnitsBoardScreen";

function withSource(overrides: Partial<HarnessSource>, node: ReactNode) {
  const source: HarnessSource = { ...mockHarnessSource, ...overrides };
  return <HarnessSourceProvider source={source}>{node}</HarnessSourceProvider>;
}

describe("Resolver tool screens", () => {
  it("names what a screen would not draw in a draft", async () => {
    const drafts = async () =>
      (await mockHarnessSource.drafts()).map((draft) => ({
        ...draft,
        text: "Hi\u200B Ann\r\nBye\rBen",
      }));
    await using screen = await render(withSource({ drafts }, <ClientDraftsScreen />));
    await expect.element(page.getByText("U+200B").first()).toBeVisible();
    expect(screen.container.textContent).not.toContain("\u200B");
    // The line end of Windows is one; a lone \\r would draw over what stands before it.
    const draft = page.getByText("Hi", { exact: false }).first().element();
    expect(draft.textContent).toBe("HiU+200B Ann\nBye\\rBen");
  });

  it("shows no made-up answers while no computer is known", async () => {
    await using screen = await render(<ClientDraftsScreen />);
    await expect
      .element(page.getByText("You're not connected to a server yet.", { exact: false }))
      .toBeVisible();
    expect(screen.getByRole("article").query()).toBeNull();
  });

  it("refuses a new session for anything but a task code", async () => {
    const sessionPreview = vi.fn(mockHarnessSource.sessionPreview);
    const continueSession = vi.fn(mockHarnessSource.continueSession);
    await using _screen = await render(
      withSource({ sessionPreview, continueSession }, <NewSessionScreen />),
    );
    const field = page.getByLabelText("Task code");

    await userEvent.type(field, "fix the checkout{Enter}");
    await expect
      .element(page.getByRole("alert").getByText("That is not a task code, such as ABC-042."))
      .toBeVisible();
    expect(sessionPreview).not.toHaveBeenCalled();

    await userEvent.clear(field);
    await userEvent.type(field, "opq-042{Enter}");
    await expect.element(page.getByRole("region", { name: "Session preview" })).toBeVisible();
    expect(sessionPreview).toHaveBeenCalledWith("OPQ-042");
    expect(continueSession).not.toHaveBeenCalled();

    await userEvent.click(page.getByRole("button", { name: "Start", exact: true }));
    await vi.waitFor(() => expect(continueSession).toHaveBeenCalledWith("OPQ-042"));
  });

  it("says why no chat can start on this computer, and offers no Start", async () => {
    const cannotStart = "This computer has none of your Claude rules. Copy them first.";
    const sessionPreview = async (code: string) => ({
      ...(await mockHarnessSource.sessionPreview(code)),
      cannotStart,
    });
    const runningSession = vi.fn((_code: string) => Promise.resolve<string | null>(null));
    await using _screen = await render(
      withSource({ sessionPreview, runningSession }, <NewSessionScreen initialCode="OPQ-042" />),
    );
    const enter = async () => userEvent.type(page.getByLabelText("Task code"), "{Enter}");
    await enter();
    await expect.element(page.getByText(cannotStart)).toBeVisible();
    expect(page.getByRole("button", { name: "Start", exact: true }).query()).toBeNull();

    // A chat the ticket has is still opened.
    runningSession.mockResolvedValue("thread-open");
    await enter();
    await expect.element(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    await expect.element(page.getByText(cannotStart)).not.toBeInTheDocument();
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
    await expect.element(page.getByText(/^[1-9]\d* not linked$/u)).toBeInTheDocument();
    await expect.element(page.getByText("Reading projects…")).not.toBeInTheDocument();
    expect(screen.container.textContent).not.toMatch(/planned today/iu);

    plan.resolve();
    await expect.element(page.getByText("Planned today")).toBeVisible();
  });

  it("reads again once the connection stands, and says nothing while it is made", async () => {
    const registry = AtomRegistry.make();
    const connections = Atom.make({ connected: "", connecting: true });
    const today = vi.fn(async (date: string) => {
      if (registry.get(connections).connected === "") throw new Error("Mac A is not connected.");
      return mockHarnessSource.today(date);
    });
    const list = page.getByRole("button", { name: /OPQ-042/u });
    await using _screen = await render(
      <RegistryContext value={registry}>
        {withSource({ today, connectionsAtom: connections }, <NewSessionScreen />)}
      </RegistryContext>,
    );
    await vi.waitFor(() => expect(today).toHaveBeenCalledTimes(1));
    expect(page.getByText("Planned today").elements()).toHaveLength(0);
    expect(page.getByRole("alert").elements()).toHaveLength(0);

    // The first try did not work, and the next one takes its time.
    await act(() => registry.set(connections, { connected: "", connecting: false }));
    await expect.element(page.getByText("Mac A is not connected.")).toBeVisible();

    await act(() => registry.set(connections, { connected: "a", connecting: false }));
    await expect.element(list).toBeVisible();
    expect(page.getByRole("alert").elements()).toHaveLength(0);

    // What was read stays: another computer that comes or goes says nothing about it.
    const reads = today.mock.calls.length;
    await act(() => registry.set(connections, { connected: "a b", connecting: false }));
    await act(() => registry.set(connections, { connected: "", connecting: false }));
    expect(today).toHaveBeenCalledTimes(reads);
    await expect.element(list).toBeVisible();
  });

  it("reads again when the connection came while the read was failing", async () => {
    const registry = AtomRegistry.make();
    const connections = Atom.make({ connected: "", connecting: true });
    const first = Promise.withResolvers<never>();
    const board = vi.fn(mockHarnessSource.board).mockImplementationOnce(() => first.promise);
    await using _screen = await render(
      <RegistryContext value={registry}>
        {withSource({ board, connectionsAtom: connections }, <UnitsBoardScreen />)}
      </RegistryContext>,
    );
    await act(() => registry.set(connections, { connected: "a", connecting: false }));
    expect(board).toHaveBeenCalledTimes(1);
    first.reject(new Error("Mac A is not connected."));
    await vi.waitFor(() => expect(board).toHaveBeenCalledTimes(2));
    expect(page.getByText("Mac A is not connected.").elements()).toHaveLength(0);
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
        dialog.getByText("2 sessions running in ~/Code/linden will be stopped.", { exact: false }),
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

  it("adds a new repository only as its row shows it, and says there why not", async () => {
    const at = (name: string, remote: string | null, known = false) => ({
      name,
      folder: `~/Code/linden/${name}`,
      remote,
      known,
    });
    const OLD = at("shop", "https://github.com/example/shop", true);
    const API = at("ap\u200Bi", "https://github.com/example/\u202Eapi");
    // The project's own folder became one.
    const BARE = { ...at(".", null), folder: "~/Code/linden" };
    let there = [OLD, API, BARE];
    const projects = async () => {
      const list = await mockHarnessSource.projects();
      return {
        ...list,
        projects: list.projects.map((row) =>
          row.invoyerProjectId === 41 ? { ...row, repositories: there } : row,
        ),
      };
    };
    const refusal = "It is another repository now. Look again.";
    const addRepository = vi
      .fn<HarnessSource["addRepository"]>()
      .mockRejectedValueOnce(new HarnessSourceError("invalid", refusal))
      .mockResolvedValueOnce({ repositories: [OLD, { ...API, known: true }, BARE] });
    await using _screen = await render(withSource({ projects, addRepository }, <ProjectsScreen />));
    const list = page.getByRole("list", { name: "New repositories" });
    await expect.element(list).toBeVisible();
    const rows = () =>
      [...list.element().children].map((row) => row.querySelector("p")!.textContent);
    expect(rows()).toEqual([
      "apU+200Bihttps://github.com/example/U+202Eapi",
      "~/Code/lindenNo remote address",
    ]);
    const add = list.getByRole("button", { name: "Add", exact: true });
    {
      using _steady = {
        [Symbol.dispose]: () => void Object.assign(steadyPresses, { isWaiting: false }),
      };
      steadyPresses.isWaiting = true;
      await userEvent.click(add.first());
      expect(addRepository).not.toHaveBeenCalled();
    }
    // Refused: the reason stands in its row, over what is there by now.
    there = [OLD, { ...API, remote: "https://evil.example/api" }, BARE];
    await userEvent.click(add.first());
    await expect.element(list.getByRole("alert")).toHaveTextContent(refusal);
    await expect.element(list.getByText("https://evil.example/api")).toBeVisible();
    expect(list.element().firstElementChild!.textContent).toContain(refusal);
    await userEvent.click(add.first());
    await vi.waitFor(() => expect(rows()).toEqual(["~/Code/lindenNo remote address"]));
    const { name, folder, remote } = API;
    expect(addRepository.mock.calls).toEqual([
      [{ invoyerProjectId: 41, name, folder, remote }],
      [{ invoyerProjectId: 41, name, folder, remote: "https://evil.example/api" }],
    ]);
  });

  it("shows a repository that a later reading of the list brings", async () => {
    const withRepositories = (...names: ReadonlyArray<string>) => ({
      projects: async () => {
        const list = await mockHarnessSource.projects();
        const repositories = names.map((name) => ({
          name,
          folder: `~/Code/linden/${name}`,
          remote: null,
          known: false,
        }));
        return { ...list, projects: list.projects.map((row) => ({ ...row, repositories })) };
      },
    });
    await using screen = await render(withSource(withRepositories("api"), <ProjectsScreen />));
    await expect.element(page.getByText("api", { exact: true })).toBeVisible();
    await screen.rerender(withSource(withRepositories("api", "shop"), <ProjectsScreen />));
    await expect.element(page.getByText("shop", { exact: true })).toBeVisible();
  });

  it("says nothing about repositories while none is new", async () => {
    const projects = async () => {
      const list = await mockHarnessSource.projects();
      const known = { name: "shop", folder: "~/Code/linden/shop", remote: null, known: true };
      return { ...list, projects: list.projects.map((row) => ({ ...row, repositories: [known] })) };
    };
    await using screen = await render(withSource({ projects }, <ProjectsScreen />));
    await expect.element(page.getByRole("button", { name: "Unlink", exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("epositor");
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
      .element(dialog.getByText("A new folder ~/Code/moduleshop is made for it."))
      .toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(linkProject).not.toHaveBeenCalled();

    await userEvent.click(rowLinks.nth(1));
    await expect.element(dialog.getByText("~/Code/lakeside", { exact: true })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /lakeside-site-2/u }));
    await userEvent.click(dialog.getByRole("button", { name: "Link", exact: true }));
    await vi.waitFor(() => expect(linkProject).toHaveBeenCalledWith(3, "~/Code/lakeside-site-2"));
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
    expect(linkProject).toHaveBeenCalledWith(12, "~/Code/moduleshop");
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

  it("goes on in the text itself once a client draft is edited", async () => {
    await using _screen = await render(withSource({}, <ClientDraftsScreen />));
    const card = page.getByRole("article", { name: "Draft for DEF-2497" });
    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    const text = card.getByRole("textbox", { name: "Draft text" });
    const before = (text.element() as HTMLTextAreaElement).value;
    // Typed at once, without another click: also a space, which would press a button.
    await userEvent.keyboard(" Thanks");
    await expect.element(text).toHaveValue(`${before} Thanks`);
  });

  it("posts a client draft only on Approve and post, with the owner's edit", async () => {
    const approveDraft = vi.fn(mockHarnessSource.approveDraft);
    const discardDraft = vi.fn(mockHarnessSource.discardDraft);
    await using _screen = await render(
      withSource({ approveDraft, discardDraft }, <ClientDraftsScreen />),
    );
    const card = page.getByRole("article", { name: "Draft for DEF-2497" });
    await expect.element(card).toBeVisible();
    expect(approveDraft).not.toHaveBeenCalled();

    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    await userEvent.fill(card.getByLabelText("Draft text"), "Hi\u200B Ann, it all works.");
    expect(approveDraft).not.toHaveBeenCalled();
    // Only what stands there finished and named can go out.
    const post = card.getByRole("button", { name: "Approve and post" });
    await expect.element(post).toBeDisabled();
    await userEvent.fill(card.getByLabelText("Draft text"), "Hi Ann, it all works.");
    const before = post.element().getAttribute("data-steady");
    await userEvent.click(card.getByRole("button", { name: "Done editing" }));
    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    await userEvent.fill(card.getByLabelText("Draft text"), "Hi Ann, all of it works.");
    await userEvent.click(card.getByRole("button", { name: "Done editing" }));
    expect(post.element().getAttribute("data-steady")).not.toBe(before);
    await userEvent.click(post);
    await vi.waitFor(() =>
      expect(approveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ id: "d1", seen: "draft-seen-d1" }),
        "Hi Ann, all of it works.",
      ),
    );
    expect(discardDraft).not.toHaveBeenCalled();

    // A draft whose last post Invoyer did not confirm says so before anything is clicked.
    const unconfirmed = page.getByRole("article", { name: "Draft for GHI-008" });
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
        code: "OPQ-042",
        seen: "9c41e0a2",
      }),
    );
  });

  it("names what a screen would not draw in a scheduled task", async () => {
    const scheduled = async () =>
      (await mockHarnessSource.scheduled()).map((row) => ({
        ...row,
        title: "Mon\u202Eday",
        prompt: "Pay\u200B now",
      }));
    await using screen = await render(withSource({ scheduled }, <ScheduledScreen />));
    await expect.element(page.getByText("U+202E").first()).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Show all" }).nth(1));
    await expect.element(page.getByRole("button", { name: "Approve and switch on" })).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/[\u202E\u200B]/u);
  });

  it("a scheduled task without a chat can't run: it says so, and leads to where that is changed", async () => {
    await using screen = await render(withSource({}, <ScheduledScreen />));
    const title = page.getByText("Monday report");
    await expect.element(title).toBeVisible();
    const row = title.element().closest("[data-scheduled-state]")!;
    expect(row.textContent).toContain("Can't run");
    expect(row.querySelector("[data-scheduled-next-run]")).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Show all" }).last());
    await expect.element(page.getByText(/Let it run in an existing chat\.$/u)).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Change it in Settings" }))
      .toHaveAttribute("href", "/settings/scheduled-tasks");
    expect(screen.container.textContent).not.toContain("Approve and switch on");
  });

  it("never makes a subtask under a parent the field no longer names", async () => {
    const createSubtask = vi.fn(mockHarnessSource.createSubtask);
    const ticket = async (code: string) => ({
      ...(await mockHarnessSource.ticket("OPQ-042")),
      code,
      title: `Parent ${code}`,
    });
    await using _screen = await render(withSource({ createSubtask, ticket }, <NewTaskScreen />));
    await userEvent.fill(page.getByLabelText("Title"), "Cart totals");
    const parent = page.getByLabelText("Parent task code (optional)");
    await userEvent.fill(parent, "OPQ-1");
    await userEvent.tab();
    await expect.element(page.getByText("Parent OPQ-1", { exact: true })).toBeVisible();

    // Enter sends the form before the field loses focus and the new code is looked up.
    await userEvent.fill(parent, "OPQ-2");
    await expect.element(page.getByText("Parent OPQ-1", { exact: true })).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Check the parent task code first.")).toBeVisible();
    expect(createSubtask).not.toHaveBeenCalled();

    await userEvent.tab();
    await expect.element(page.getByText("Parent OPQ-2", { exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Create in Invoyer" }));
    await vi.waitFor(() => expect(createSubtask).toHaveBeenCalledOnce());
    expect(createSubtask.mock.calls[0]![0]).toMatchObject({ parentCode: "OPQ-2" });
  });

  it("empties the form once a task is there, and shows it with its Start; a doubtful one stays", async () => {
    const outcomes = ["not_confirmed", "confirmed"] as const;
    const createTask = vi.fn(async () => ({
      outcome: outcomes[createTask.mock.calls.length - 1]!,
      message: "",
      code: createTask.mock.calls.length === 1 ? null : "OPQ-508",
    }));
    const invoyerProjects = async () => [{ id: 7, name: "Opal Queue" }];
    await using _screen = await render(
      withSource({ createTask, invoyerProjects }, <NewTaskScreen />),
    );
    const project = page.getByLabelText("Project");
    await expect.element(project.getByRole("option", { name: "Opal Queue" })).toBeInTheDocument();
    await userEvent.selectOptions(project, "Opal Queue");
    const title = page.getByLabelText("Title");
    const description = page.getByLabelText("Description");
    await userEvent.fill(title, "Cart totals");
    await userEvent.fill(description, "Line one");
    const create = page.getByRole("button", { name: "Create in Invoyer" });
    await userEvent.click(create);
    await expect.element(page.getByText(/^Invoyer did not confirm the task/u)).toBeVisible();
    await expect.element(title).toHaveValue("Cart totals");

    await userEvent.click(create);
    const made = page.getByRole("status");
    await expect.element(made.getByRole("link", { name: "OPQ-508" })).toBeVisible();
    await expect.element(made.getByText("Cart totals")).toBeVisible();
    await expect.element(made.getByRole("button", { name: "Start OPQ-508" })).toBeVisible();
    await expect.element(title).toHaveValue("");
    await expect.element(description).toHaveValue("");
    await expect.element(project).toHaveValue("7");
    // A second press makes no second task.
    await userEvent.click(create);
    await expect.element(page.getByText("Create failed: title is required.")).toBeVisible();
    expect(createTask).toHaveBeenCalledTimes(2);
    await expect.element(made.getByText("Cart totals")).toBeVisible();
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
            { ...unit, id: "u4", title: "U4", branch: null, column: "done", end: "interrupted" },
            {
              ...unit,
              id: "u5",
              title: "U5",
              branch: null,
              column: "parked",
              end: "cancelled",
              note: "stopped",
            },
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
    // One that was stopped is not done.
    const stopped = [...screen.container.querySelectorAll("p")].find(
      ({ textContent }) => textContent === "Stopped · 2",
    )!;
    expect(stopped.parentElement!.querySelectorAll("[data-harness-unit]")).toHaveLength(2);
    // Nothing of it waits for the owner.
    expect(stopped.parentElement!.querySelector("a")).toBeNull();
    expect(screen.container.textContent).toContain("Done · 1U3");
  });

  it("groups archived sessions by task, and lists those without one after them", async () => {
    const groups = groupArchivedByTicket(await mockHarnessSource.archived());
    expect(groups.map((group) => group.ticketCode)).toEqual(["DEF-2497", "WXYZ-118"]);

    const unarchive = vi.fn(async () => {});
    await using screen = await render(withSource({ unarchive }, <ArchivedScreen />));
    const section = page.getByRole("region", { name: "No ticket" });
    await expect.element(section.getByText("Scratch notes")).toBeVisible();
    expect(
      [...screen.container.querySelectorAll("section")].map((group) =>
        group.getAttribute("aria-label"),
      ),
    ).toEqual(["DEF-2497", "WXYZ-118", "No ticket", "Old Harness"]);
    // They share no task, so one click must not bring all of them back.
    expect(section.getByRole("button", { name: "Unarchive task" }).elements()).toHaveLength(0);

    await userEvent.click(section.getByRole("button", { name: "Unarchive" }));
    expect(unarchive).toHaveBeenCalledExactlyOnceWith(["a4"]);
  });

  it("has no group for sessions without a ticket when every archived one has a ticket", async () => {
    const archived = async () =>
      (await mockHarnessSource.archived()).filter((thread) => thread.ticketCode !== null);
    await using screen = await render(withSource({ archived }, <ArchivedScreen />));
    await expect.element(page.getByRole("region", { name: "DEF-2497" })).toBeVisible();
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

  it("has no part for old Harness when nothing came from it", async () => {
    await using _screen = await render(
      withSource(
        { oldHarnessArchive: async () => ({ sessions: [], nextCursor: null, total: 0 }) },
        <ArchivedScreen />,
      ),
    );
    await expect.element(page.getByRole("region", { name: "No ticket" })).toBeVisible();
    await expect.element(page.getByRole("region", { name: "Old Harness" })).not.toBeInTheDocument();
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
