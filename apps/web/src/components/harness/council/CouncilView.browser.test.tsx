import type {
  HarnessCouncilFinding,
  HarnessCouncilReview,
} from "@t3tools/contracts/harnessCouncil";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { expectTimeFormatFollowed } from "../../../../test/timeFormat";
import { CouncilView } from "./CouncilView";

const finding = (overrides: Partial<HarnessCouncilFinding>): HarnessCouncilFinding => ({
  id: "F1",
  severity: "High",
  title: "Replayed webhook pays twice",
  location: "PayoutService.php:88",
  verdict: "fixed",
  claim: null,
  reason: null,
  commit: "4be19c2",
  ...overrides,
});

const review = (overrides: Partial<HarnessCouncilReview>): HarnessCouncilReview => ({
  ticketCode: "KAS-051",
  target: "diff",
  round: 1,
  recordedAt: "2026-12-22T10:00:00.000Z",
  scores: [],
  findings: [],
  diff: null,
  tokens: null,
  ...overrides,
});

// Newest first, as the server sends them.
const REVIEWS: ReadonlyArray<HarnessCouncilReview> = [
  review({
    round: 2,
    scores: [
      { lens: "Security and data", score: 8 },
      { lens: "Test quality", score: 7 },
    ],
    findings: [
      finding({
        id: "F2",
        severity: "Low",
        title: "Split payout loses a cent",
        verdict: "rejected",
        claim: "Float division before rounding.",
        reason: "Integer cents end to end.",
        commit: null,
      }),
    ],
    diff: { files: 3, added: 44, removed: 9 },
    tokens: 90_000,
  }),
  review({
    scores: [{ lens: "Security and data", score: 5 }],
    findings: [finding({})],
  }),
  review({ ticketCode: "INVR-595", target: "plan" }),
];

const cells = (row: Element) => [...row.children].map((cell) => cell.textContent);

async function wideWindow() {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1280, 900);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

describe("Council", () => {
  it("shows both rounds' scores and each round's findings with the rejection's reason", async () => {
    await using _window = await wideWindow();
    await using screen = await render(<CouncilView reviews={REVIEWS} error={null} />, {
      router: "/council",
    });
    await expect.element(screen.getByText("Split payout loses a cent")).toBeVisible();
    expect([...screen.container.querySelectorAll("tr")].map(cells)).toEqual([
      ["Lens", "Round 1", "Round 2"],
      ["Security and data", "5/10", "8/10"],
      ["Test quality", "not recorded", "7/10"],
    ]);
    await expect.element(screen.getByText("Float division before rounding.")).toBeVisible();
    await expect.element(screen.getByText("Integer cents end to end.")).toBeVisible();
    await expect.element(screen.getByText("+44 −9")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /Round 1/ }));
    await expect.element(screen.getByText("Fixed · 4be19c2")).toBeVisible();
    await expect.element(screen.getByText("Split payout loses a cent")).not.toBeInTheDocument();
    // Round 1 came without the diff's size or the reviewers' tokens.
    expect(
      screen.container.querySelector("section[aria-label='This round']")!.textContent,
    ).toContain("Reviewer tokensnot recorded");
    // Answering happens in the session; the page offers no way to do it.
    expect(
      [...screen.container.querySelectorAll("header ~ div button")].map((el) => el.textContent),
    ).toEqual(["KAS-051", "Round 11 finding", "Round 21 finding"]);
  });

  it("says what a partly filled review left out", async () => {
    await using _window = await wideWindow();
    await using screen = await render(
      <CouncilView
        reviews={[
          review({
            findings: [
              finding({ verdict: "rejected", location: null, commit: null }),
              finding({ title: "Second with the same id", commit: null }),
            ],
          }),
        ]}
        error={null}
      />,
      { router: "/council" },
    );
    await expect.element(screen.getByText(/place not recorded/)).toBeVisible();
    await expect.element(screen.getByText("Fixed · commit not recorded")).toBeVisible();
    expect([...screen.container.querySelectorAll("dl")].map((el) => el.textContent)).toEqual([
      "Reviewer's claimnot recordedWhy it was rejectednot recorded",
    ]);
    expect(screen.container.querySelector("section[aria-label='Scores']")!.textContent).toContain(
      "not recorded",
    );
  });

  it("shows only the verdict of a plan's fixed finding, which has no commit", async () => {
    await using screen = await render(
      <CouncilView
        reviews={[review({ target: "plan", findings: [finding({ commit: null })] })]}
        error={null}
      />,
      { router: "/council" },
    );
    await expect.element(screen.getByText("Replayed webhook pays twice")).toBeInTheDocument();
    expect(screen.container.querySelector("li")!.textContent).toMatch(/Fixed$/u);
  });

  it("says when a round was recorded in the chosen time format", () =>
    expectTimeFormatFollowed(async () => {
      await using _window = await wideWindow();
      await using screen = await render(<CouncilView reviews={REVIEWS} error={null} />, {
        router: "/council",
      });
      await expect.element(screen.getByText("Recorded", { exact: true })).toBeVisible();
      const round = screen.container.querySelector("section[aria-label='This round']");
      return /Recorded.*?(?=Files)/.exec(round?.textContent ?? "")?.[0];
    }));

  it("switches ticket with the picker", async () => {
    await using _window = await wideWindow();
    await using screen = await render(<CouncilView reviews={REVIEWS} error={null} />, {
      router: "/council",
    });
    await userEvent.click(screen.getByRole("combobox", { name: "Ticket" }));
    await userEvent.click(screen.getByRole("option", { name: "INVR-595" }));
    await expect.element(screen.getByText("This round recorded no findings.")).toBeVisible();
    await expect.element(screen.getByText("Split payout loses a cent")).not.toBeInTheDocument();
  });

  it("tells an empty record from a failed read", async () => {
    await using _window = await wideWindow();
    await using screen = await render(<CouncilView reviews={[]} error={null} />, {
      router: "/council",
    });
    await expect.element(screen.getByText(/No council review is recorded yet/)).toBeVisible();
    await screen.rerender(<CouncilView reviews={null} error="The server is not connected." />);
    await expect.element(screen.getByText("The server is not connected.")).toBeVisible();
    await expect.element(screen.getByText(/No council review/)).not.toBeInTheDocument();
  });
});
