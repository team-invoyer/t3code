import type { AllTests, TestAt } from "@t3tools/client-runtime/harness/tests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessAskedQuestions } from "@t3tools/contracts/harnessQuestions";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../../test/render";
import { harnessTest, TEST_COMPUTER, testChecks, testQuestion } from "../../../../test/tests";
import { testingRuns } from "../session/testingRun";
import { runRows } from "./stepRuns";
import { TestsView } from "./TestsView";

const NOW = Date.parse("2026-12-29T14:04:00Z");
const MAC_B = EnvironmentId.make("mac-b");
const TREE = "8c41e02d5b7f";

const at = (...of: Parameters<typeof harnessTest>): TestAt => ({
  environmentId: TEST_COMPUTER,
  test: harnessTest(...of),
});
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** The rows of the drawing. */
const DRAWN: ReadonlyArray<TestAt> = [
  at("ready", { ticket: "ABC-330", updatedAt: ago(4), question: testQuestion() }),
  at("fixing", {
    ticket: "ABC-071",
    updatedAt: ago(0),
    record: { title: "Seller import from a file", checks: testChecks("ppfwww"), faultsFixed: 0 },
  }),
  at("testing", {
    ticket: "ABC-280",
    updatedAt: ago(0),
    record: { title: "Work schedule, new column", checks: testChecks("ppptww"), faultsFixed: 0 },
  }),
  at("live", {
    ticket: "ABC-121",
    updatedAt: ago(60),
    record: { title: "Sitemap of all modules", checks: testChecks("pppppppp"), faultsFixed: 2 },
  }),
  at("accepted", {
    ticket: "ABC-101",
    updatedAt: ago(24 * 60),
    question: testQuestion({ kind: "go-live", options: ["Put it live", "Not yet"] }),
    record: { title: "Warranty term", checks: testChecks("ppppp"), faultsFixed: 0 },
  }),
];

/** What a session is called when not "ABC-042 — <session>". */
const TITLES: Record<string, string> = {
  going: "ABC-042-3 going",
  loose: "ABC-050-2: loose",
  free: "Cart for ABC-042",
};
/** Sessions with no ticket of their own or from a parent. */
const UNLINKED = ["loose", "free"];

/** One request of a session, asked at 10:<minute>; no answer leaves it open. */
const ask =
  (session: string, question: string, answer?: string) =>
  (minute: number): HarnessAskedQuestions => ({
    threadId: ThreadId.make(session),
    threadTitle: TITLES[session] ?? `ABC-042 — ${session}`,
    ticketCode: UNLINKED.includes(session) ? null : "ABC-042",
    requestId: RuntimeRequestId.make(`request-${minute}`),
    status: answer === undefined ? "pending" : "answered",
    askedAt: new Date(2026, 11, 22, 10, minute).toISOString(),
    questions: [{ id: "q", header: "Testing", question, options: [] }],
    answers: answer === undefined ? null : { q: answer },
    answeredAt: answer === undefined ? null : new Date(2026, 11, 22, 11, minute).toISOString(),
  });

/** The runs of requests in the order they were asked, one a minute from 10:01. */
const runsOf = (requests: ReadonlyArray<ReturnType<typeof ask>>, truncated = false) =>
  runRows(
    testingRuns(requests.map((request, index) => request(index + 1)).toReversed(), truncated),
  ).map((row) => ({ environmentId: TEST_COMPUTER, ...row }));

const view = (
  tests: ReadonlyArray<TestAt>,
  over: Partial<Omit<ComponentProps<typeof TestsView>, "all">> & {
    readonly all?: Partial<AllTests>;
  } = {},
) => (
  <div className="flex h-dvh flex-col bg-card px-6 py-5">
    <TestsView
      known
      nowMs={NOW}
      computerName={() => undefined}
      away={[]}
      runs={[]}
      runsCut={false}
      error={null}
      onOpen={() => {}}
      onOpenRun={() => {}}
      {...over}
      all={{ tests, read: new Set([TEST_COMPUTER]), old: new Set(), ...over.all }}
    />
  </div>
);

/** Each band's title and its rows: ticket, title, blocks or tally, state, age and button. */
const listed = (container: Element) =>
  [...container.querySelectorAll("section")].map((band) => [
    band.getAttribute("aria-label"),
    ...[...band.querySelectorAll("[data-harness-test-row]")].map((row) => {
      const [code, title, state, age] = [...row.querySelectorAll("p")].map((p) => p.textContent);
      const bar = row.querySelector("[data-harness-check-bar]");
      const detail = bar?.childElementCount ?? row.querySelector(".w-37\\.5")!.textContent;
      return [code, title, detail, state, age, row.querySelector("button")?.textContent ?? null];
    }),
  ]);

describe("Testing runs", () => {
  it("lists every ticket's test by who has to do something, as drawn", async () => {
    await using screen = await render(view(DRAWN));
    await expect
      .element(screen.getByRole("heading", { name: "1 ticket waits on you" }))
      .toBeVisible();
    expect(listed(screen.container)).toEqual([
      [
        "Waits on you",
        ["ABC-330", "Hide one brand in the Latvian shop", 6, "6 of 6 passed", "4m", "Check it"],
      ],
      [
        "In progress",
        ["ABC-071", "Seller import from a file", 6, "Fixing, try 1 of 3", "now", "Watch"],
        ["ABC-280", "Work schedule, new column", 6, "Testing 4 of 6", "now", "Watch"],
      ],
      // What the band says already is not said again on its rows.
      ["Not live yet", ["ABC-101", "Warranty term", "5 of 5", "", "1d", "Look"]],
      [
        "Done",
        [
          "ABC-121",
          "Sitemap of all modules",
          "8 of 8 · 2 faults fixed",
          "Live, checked",
          "1h",
          "Pictures",
        ],
      ],
    ]);
  });

  it("titles its only band just where the heading does not say what it is", async () => {
    await using screen = await render(view(DRAWN.slice(0, 1)));
    const title = screen.container.getElementsByTagName("h3");
    await expect
      .element(screen.getByRole("heading", { name: "1 ticket waits on you" }))
      .toBeVisible();
    expect(title).toHaveLength(0);
    expect(listed(screen.container).map(([band]) => band)).toEqual(["Waits on you"]);
    await screen.rerender(view(DRAWN.slice(1, 2)));
    expect(title[0]?.textContent).toBe("In progress");
  });

  it("shows one band alone, and all again once that band is empty", async () => {
    await using screen = await render(view(DRAWN));
    const filters = screen.getByRole("group", { name: "Which tests to show" });
    expect(filters.element().textContent).toBe(
      "AllWaits on you 1In progress 2Not live yet 1Done 1",
    );
    await filters.getByRole("button", { name: "Waits on you 1" }).click();
    expect(listed(screen.container).map(([band]) => band)).toEqual(["Waits on you"]);
    await screen.rerender(view(DRAWN.slice(1)));
    await expect
      .element(filters.getByRole("button", { name: "All", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    expect(listed(screen.container).map(([band]) => band)).toEqual([
      "In progress",
      "Not live yet",
      "Done",
    ]);
  });

  it("opens a test by its one button, and never answers it", async () => {
    const onOpen = vi.fn();
    await using screen = await render(view(DRAWN, { onOpen }));
    for (const name of ["Check it ABC-330", "Watch ABC-280", "Look ABC-101"]) {
      await screen.getByRole("button", { name }).click();
    }
    expect(onOpen.mock.calls.map(([opened]) => opened.test.ticket)).toEqual([
      "ABC-330",
      "ABC-280",
      "ABC-101",
    ]);
  });

  it("says in red what failed on the live system, on top, and leads to its chat", async () => {
    const note = "The basket shows no price.";
    const live = { state: "bad" as const, from: "Mac B", note, owed: [], at: null };
    const bad = at("liveBad", { ticket: "ABC-404", record: { title: "Basket", live } });
    const onOpen = vi.fn();
    await using screen = await render(view([...DRAWN, bad], { onOpen }));
    const row = screen.container.querySelector("[data-harness-test-row]")!;
    expect(row.getAttribute("data-harness-test-row")).toBe("ABC-404");
    const red = getComputedStyle(screen.getByText(`Mac B: ${note}`).element()).color;
    const [, title] = row.querySelectorAll("p");
    expect(getComputedStyle(title!).color).toBe(red);
    expect(screen.getByRole("heading", { name: "Live, a check failed" }).query()).not.toBeNull();
    expect(row.textContent).not.toContain("Live, a check failed");
    await screen.getByRole("button", { name: "Open chat ABC-404" }).click();
    expect(onOpen).toHaveBeenCalledWith(bad, "chat");
  });

  it("names the computers where there are several, and fades what one said before it went away", async () => {
    const elsewhere: TestAt = { ...at("live", { ticket: "ABC-007" }), environmentId: MAC_B };
    await using screen = await render(
      view([...DRAWN, elsewhere], {
        known: false,
        all: { old: new Set([MAC_B]) },
        away: ["Mac B"],
        computerName: (id) => (id === MAC_B ? "Mac B" : "Mac A"),
      }),
    );
    await expect.element(screen.getByText("Not connected: Mac B")).toBeVisible();
    const faded = [...screen.container.querySelectorAll("[data-harness-test-row]")].filter(
      (row) => getComputedStyle(row).opacity !== "1",
    );
    expect(faded.map((row) => row.getAttribute("data-harness-test-row"))).toEqual(["ABC-007"]);
    expect(faded[0]!.textContent).toContain("Mac B");
  });

  it("shows only the state of a test that a newer version wrote", async () => {
    await using screen = await render(view([at("ready", { record: null })]));
    expect(listed(screen.container)).toEqual([
      [
        "In progress",
        ["ABC-330", "This test was written by a newer version", 0, "Tested", "4m", null],
      ],
    ]);
  });

  it.each([1122, 682])("keeps every row inside the page, %s px wide", async (width) => {
    const before = { width: window.innerWidth, height: window.innerHeight };
    await using _size = {
      [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
    };
    await page.viewport(width + 48, 900);
    const long = at("ready", {
      ticket: "ABC-2192-14",
      question: testQuestion(),
      record: { title: "New partner on the map with an unusually long name for a shop ".repeat(2) },
    });
    await using screen = await render(view([long, ...DRAWN]));
    const list = screen.container.querySelector("section")!.parentElement!;
    expect(Math.round(list.getBoundingClientRect().width)).toBe(width);
    for (const row of screen.container.querySelectorAll("[data-harness-test-row]")) {
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      const [title, state] = [...row.querySelectorAll("p")].slice(1);
      // Cut only where there is no more room.
      expect(title!.scrollWidth <= title!.clientWidth || title!.clientWidth > 300).toBe(true);
      expect(title!.getBoundingClientRect().top < state!.getBoundingClientRect().top - 10).toBe(
        width < 896,
      );
    }
  });
});

describe("runs of the earlier kind", () => {
  it("stay in the same list under the tests: waiting on the owner first, then the newest", async () => {
    const runs = runsOf([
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
      ask("free", "smoke-step 22222222 1/1 One", "Pass"),
    ]);
    const onOpenRun = vi.fn();
    await using screen = await render(view(DRAWN, { runs, onOpenRun }));
    expect(listed(screen.container).map(([band]) => band)).toEqual([
      "Waits on you",
      "In progress",
      "Not live yet",
      "Done",
      "Step by step",
    ]);
    expect(
      listed(screen.container)
        .at(-1)!
        .slice(1)
        .map((row) => row!.slice(0, 4)),
    ).toEqual([
      ["ABC-042", "waiting", "1 of 2", "Step 2 waits on you"],
      ["No ticket", "Cart for ABC-042", "1 of 1", "Not confirmed yet"],
      // Its header takes the code from the title too.
      ["ABC-050-2", "loose", "1 of 1", "You confirmed production"],
      ["ABC-042", "unsigned", "1 of 1", "Not confirmed yet"],
      ["ABC-042", "ABC-042-3 going", "1 of 3", "Not finished"],
      ["ABC-042", "broken", "1 of 2", "Feedback"],
      ["ABC-042", "declined", "1 of 1", "You did not confirm"],
      ["ABC-042", "signed", "1 of 1", "You confirmed"],
    ]);
    expect(screen.container.textContent).not.toMatch(/smoke/i);
    await screen.getByRole("button", { name: "Open session ABC-042" }).first().click();
    expect(onOpenRun.mock.calls[0]![0].run.threadId).toBe("waiting");
    await screen.getByRole("button", { name: "Step by step 8" }).click();
    expect(listed(screen.container).map(([band]) => band)).toEqual(["Step by step"]);
  });

  it("leave out one whose first steps are cut off, and say so", async () => {
    const runs = runsOf(
      [
        ask("cut", "smoke-step aaaaaaaa 5/6 Five", "Pass"),
        ask("whole", "smoke-step bbbbbbbb 1/1 One", "Pass"),
      ],
      true,
    );
    await using screen = await render(view([], { runs, runsCut: true }));
    await expect.element(screen.getByText("Older runs aren't listed.")).toBeVisible();
    expect(listed(screen.container)).toEqual([
      [
        "Step by step",
        ["ABC-042", "whole", "1 of 1", "Not confirmed yet", expect.any(String), "Open session"],
      ],
    ]);
  });
});

it("tells empty, still being read and failed apart", async () => {
  await using screen = await render(view([]));
  await expect.element(screen.getByText("No tests yet")).toBeVisible();
  await screen.rerender(view([], { known: false, all: { read: new Set() } }));
  await expect.element(screen.getByText("Reading the tests…")).toBeVisible();
  await screen.rerender(view([], { error: "The server is away" }));
  await expect.element(screen.getByRole("alert")).toHaveTextContent("The server is away");
});
