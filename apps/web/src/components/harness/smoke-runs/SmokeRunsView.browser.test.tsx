import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import type { HarnessAskedQuestions } from "@t3tools/contracts/harnessQuestions";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";

import { render } from "../../../../test/render";
import { SmokeRunsView } from "./SmokeRunsView";

const TREE = "8c41e02d5b7f";
let requests = 0;

/** What a session is called when not "KAS-042 — <session>". */
const TITLES: Record<string, string> = { loose: "KAS-042 loose", going: "KAS-042-3 going" };

/** One request of a session; no answer leaves it open. Later calls are later in time. */
const ask = (session: string, question: string, answer?: string): HarnessAskedQuestions => {
  requests += 1;
  return {
    threadId: ThreadId.make(session),
    threadTitle: TITLES[session] ?? `KAS-042 — ${session}`,
    ticketCode: session === "loose" ? null : "KAS-042",
    requestId: RuntimeRequestId.make(`request-${requests}`),
    status: answer === undefined ? "pending" : "answered",
    askedAt: new Date(2026, 11, 22, 10, requests).toISOString(),
    questions: [{ id: "q", header: "Testing", question, options: [] }],
    answers: answer === undefined ? null : { q: answer },
    answeredAt: answer === undefined ? null : new Date(2026, 11, 22, 11, requests).toISOString(),
  };
};

const view = (rows: ReadonlyArray<HarnessAskedQuestions>, truncated = false) => (
  <SmokeRunsView
    environmentId={EnvironmentId.make("env-1")}
    list={{ rows: rows.toReversed(), truncated }}
    error={null}
  />
);

const cells = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-harness-smoke-run]")].map((row) => [
    row.getAttribute("data-harness-smoke-run"),
    row.querySelector("[data-run-session]")?.textContent,
    row.querySelector("[data-run-answers]")?.textContent,
    row.querySelector("[data-run-state]")?.textContent,
  ]);

describe("Testing runs", () => {
  it("lists each session's run: waiting on the owner first, then the newest", async () => {
    await using screen = await render(
      view([
        ask("waiting", "smoke-step aaaaaaaa 1/2 One", "Pass"),
        ask("waiting", "smoke-step aaaaaaaa 2/2 Two"),
        ask("signed", "smoke-step bbbbbbbb 1/1 One", "Pass"),
        ask("signed", `smoke-pass ${TREE}`, "Yes, PASS"),
        ask("declined", "smoke-step cccccccc 1/1 One", "Pass"),
        ask("declined", `smoke-pass ${TREE}`, "No"),
        ask("broken", "smoke-step dddddddd 1/2 One", "Logo is old"),
        ask("broken", "smoke-step dddddddd 2/2 Two", "Pass"),
        ask("going", "smoke-step eeeeeeee 1/3 One", "Pass"),
        ask("unsigned", "smoke-step ffffffff 1/1 One", "Pass"),
        ask("loose", "smoke-step 11111111 1/1 One", "Pass"),
        ask("loose", "prod-smoke-pass 8c41e02d5b7f", "Yes, prod PASS"),
      ]),
    );
    await expect.element(screen.getByRole("table", { name: "Testing runs" })).toBeVisible();
    expect(cells(screen.container)).toEqual([
      ["aaaaaaaa", "KAS-042waiting", "1 of 2", "Step 2 waits on you"],
      ["11111111", "No ticketKAS-042 loose", "1 of 1", "You confirmed production"],
      ["ffffffff", "KAS-042unsigned", "1 of 1", "Not confirmed yet"],
      ["eeeeeeee", "KAS-042KAS-042-3 going", "1 of 3", "Not finished"],
      ["dddddddd", "KAS-042broken", "1 of 2", "Feedback"],
      ["cccccccc", "KAS-042declined", "1 of 1", "You did not confirm"],
      ["bbbbbbbb", "KAS-042signed", "1 of 1", "You confirmed"],
    ]);
    expect(screen.container.textContent).not.toContain("Older runs aren't listed.");
  });

  it("shows when a run last asked in the chosen time format", async () => {
    using _settings = {
      [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
    };
    const rows = [ask("one", "smoke-step aaaaaaaa 1/1 One", "Pass")];
    const shown = async (timestampFormat: "12-hour" | "24-hour") => {
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, timestampFormat });
      await using screen = await render(view(rows));
      return screen.container.querySelector("[data-run-time]")?.textContent;
    };
    expect(await shown("24-hour")).toMatch(/10:\d\d$/);
    expect(await shown("12-hour")).toMatch(/10:\d\d\sAM$/);
  });

  it("opens the run's session on its Testing tab", async () => {
    await using screen = await render(view([ask("one", "smoke-step aaaaaaaa 1/2 One", "Pass")]));
    await screen.getByRole("button", { name: "Open session" }).click();
    await vi.waitFor(() => {
      const { pathname, search } = screen.router!.state.location;
      expect([pathname, search]).toEqual(["/env-1/one", { sessionTab: "smoke" }]);
    });
  });

  it("leaves out a run whose first steps are cut off, and says so", async () => {
    await using screen = await render(
      view(
        [
          ask("cut", "smoke-step aaaaaaaa 5/6 Five", "Pass"),
          ask("whole", "smoke-step bbbbbbbb 1/1 One", "Pass"),
        ],
        true,
      ),
    );
    await expect.element(screen.getByText("Older runs aren't listed.")).toBeVisible();
    expect(cells(screen.container).map(([run]) => run)).toEqual(["bbbbbbbb"]);
  });

  it("tells empty, loading and failed apart", async () => {
    const empty = "No session has run a test with you yet.";
    await using screen = await render(view([]));
    await expect.element(screen.getByText(empty)).toBeVisible();
    const loading = { environmentId: EnvironmentId.make("env-1"), list: null };
    await screen.rerender(<SmokeRunsView {...loading} error={null} />);
    await expect.element(screen.getByText("Loading the testing runs…")).toBeVisible();
    await screen.rerender(<SmokeRunsView {...loading} error="The server is away" />);
    await expect.element(screen.getByRole("alert")).toHaveTextContent("The server is away");
    expect(screen.container.textContent).not.toContain(empty);
  });
});
