import { EnvironmentId } from "@t3tools/contracts";
import type { TicketDetail } from "@t3tools/contracts/tickets";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { HarnessSessionView } from "./HarnessSessionFrame";
import type { HarnessSessionInfo, SessionTicket } from "./sessionData";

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

const frame = () => (
  <HarnessSessionView viewKey="env-1:thread-1" session={session} ticket={loaded}>
    <div />
  </HarnessSessionView>
);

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
});
