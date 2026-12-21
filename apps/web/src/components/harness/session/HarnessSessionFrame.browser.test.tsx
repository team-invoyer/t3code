import { EnvironmentId } from "@t3tools/contracts";
import type { TicketDetail } from "@t3tools/contracts/tickets";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { HarnessSessionView } from "./HarnessSessionFrame";
import type { HarnessSessionInfo, MergeOutcome, SessionTicket } from "./sessionData";
import { sessionTestingRun, type TestingRun } from "./testingRun";

const ticket: TicketDetail = {
  code: "INVR-596",
  title: "Harness hello",
  stage: 1,
  stageLabel: "Not started",
  blockedReason: null,
  status: null,
  project: { id: 3, name: "invoyer-admin" },
  parentCode: null,
  gameplan: null,
  scope: "<p>Say hello from the harness admin page.</p>",
  acceptanceCriteria: null,
  testQaPlan: null,
  flowchart: null,
  estimatedHours: null,
  loggedHours: null,
  handoff: { blocks: [], parked: [], deviations: [], nextAction: null },
};

const session: HarnessSessionInfo = {
  environmentId: EnvironmentId.make("env-1"),
  ticketCode: "INVR-596",
  ticketTitle: "Harness hello",
  branch: "chore/INVR-596-harness-hello",
  pullRequest: null,
};

const loaded: SessionTicket = {
  ticket,
  ticketError: null,
  comments: [],
  commentsError: null,
  onPost: () => Promise.resolve({ kind: "confirmed" }),
};

const frame = (
  options: {
    readonly session?: HarnessSessionInfo;
    readonly ticket?: SessionTicket;
    readonly testingRun?: TestingRun | null;
    readonly merge?: (() => Promise<MergeOutcome>) | null;
  } = {},
) => (
  <HarnessSessionView
    viewKey="env-1:thread-1"
    session={options.session ?? session}
    ticket={options.ticket ?? loaded}
    testingRun={options.testingRun ?? null}
    merge={options.merge ?? null}
  >
    <div />
  </HarnessSessionView>
);

const withPr: HarnessSessionInfo = {
  ...session,
  pullRequest: {
    number: 42,
    state: "open",
    headBranch: "chore/INVR-596-harness-hello",
    baseBranch: "main",
  },
};
const atStage = (stage: number): SessionTicket => ({ ...loaded, ticket: { ...ticket, stage } });

describe("Session frame", () => {
  it("shows the session's own branch and ticket, with no PR or ship action it does not have", async () => {
    await using screen = await render(frame(), { router: false });
    await expect.element(screen.getByText("Say hello from the harness admin page.")).toBeVisible();
    const header = screen.container.querySelector("[data-harness-session-header]")!;
    expect(header.textContent).toContain("chore/INVR-596-harness-hello");
    expect(header.textContent).not.toContain("PR #");
    expect(screen.container.querySelector("[data-harness-shipping-bar]")).toBeNull();
    expect(screen.container.textContent).not.toContain("Merge and ship");
    expect(screen.container.textContent).not.toContain("kasdar");
  });

  it("highlights the delivery stage the ticket is at", async () => {
    await using screen = await render(frame(), { router: false });
    const strip = screen.container.querySelector("[data-harness-delivery-strip]")!;
    await expect.element(screen.getByText("Say hello from the harness admin page.")).toBeVisible();
    expect(strip.querySelector("[data-current]")?.textContent).toBe("Scoping");
    expect(strip.textContent).not.toContain("Testing");
    expect(screen.container.querySelector("aside")?.textContent).not.toContain("In testing");
  });

  it("lists the session's testing run with each step's answer", async () => {
    const question = (n: number, title: string) => `smoke-step 3f9a2c1e ${n}/3 ${title}`;
    const run = sessionTestingRun(
      [1, 2, 3].map((n) => ({
        requestId: `r${n}`,
        askedAt: n,
        questions: [{ id: question(n, `Step ${n}`), question: question(n, `Step ${n}`) }],
      })),
      [
        {
          id: "r1",
          status: "resolved",
          resolvedAt: 10,
          answers: { [question(1, "Step 1")]: "Pass" },
        },
        {
          id: "r2",
          status: "resolved",
          resolvedAt: 11,
          answers: { [question(2, "Step 2")]: "Label cut off" },
        },
        {
          id: "r3",
          status: "resolved",
          resolvedAt: 12,
          answers: { [question(3, "Step 3")]: "Pass" },
        },
      ],
    );
    await using screen = await render(frame({ testingRun: run }), { router: false });
    await screen.getByRole("tab", { name: "Testing" }).click();
    await expect.element(screen.getByText("Run 3f9a2c1e")).toBeVisible();
    const rows = [...screen.container.querySelectorAll("[data-smoke-step]")];
    expect(rows.map((row) => row.getAttribute("data-state"))).toEqual(["pass", "feedback", "pass"]);
    expect(rows[1]?.textContent).toContain("Label cut off");
    expect(screen.container.textContent).not.toContain("No testing run for this session yet.");
  });

  it("offers Merge only from stage 9, and asks before merging", async () => {
    let calls = 0;
    const merge = () => {
      calls += 1;
      return Promise.resolve<MergeOutcome>({ ok: true, sha: "def456" });
    };
    {
      await using screen = await render(frame({ session: withPr, ticket: atStage(8), merge }), {
        router: false,
      });
      await expect.element(screen.getByRole("list", { name: "Shipping gates" })).toBeVisible();
      expect(screen.container.querySelector("[data-harness-shipping-bar] button")).toBeNull();
    }
    await using screen = await render(frame({ session: withPr, ticket: atStage(9), merge }), {
      router: false,
    });
    await screen.getByRole("button", { name: "Merge" }).click();
    await expect
      .element(
        screen.getByText("Merging may deploy production on some projects.", { exact: false }),
      )
      .toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Merge PR #42?" })).toBeVisible();
    expect(calls).toBe(0);
    await screen.getByRole("alertdialog").getByRole("button", { name: "Merge" }).click();
    await expect.element(screen.getByText("Merged", { exact: true }).last()).toBeVisible();
    expect(calls).toBe(1);
  });
});
