import type { HarnessGateHost } from "@t3tools/contracts/harnessGate";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { HarnessGateClientContext, type HarnessGateClient } from "./harnessGateClient";
import { ServersPage } from "./ServersPage";

describe("Servers", () => {
  it("stops trusting a host with one click", async () => {
    const distrust = vi.fn<(host: HarnessGateHost) => Promise<void>>(async () => undefined);
    const revokeSession = vi.fn<(threadId: string) => Promise<void>>(async () => undefined);
    const client: HarnessGateClient = {
      snapshot: {
        kind: "ready",
        value: {
          log: [
            {
              threadId: "t1",
              command: "ssh forge@kasdar.lt 'df -h'",
              hosts: ["forge@kasdar.lt"],
              status: "allowed_for_session",
              reason: null,
              at: 1_766_100_000_000,
            },
          ],
          trusted: [
            { tool: "ssh", host: "forge@kasdar.lt" },
            { tool: "ssh", host: "tutoring-prod" },
          ],
          allows: [{ threadId: "t1", tool: "ssh", host: "forge@kasdar.lt" }],
        },
      },
      distrust,
      revokeSession,
      sessionTitle: (threadId) => (threadId === "t1" ? "KAS-042 production smoke" : null),
    };
    await using _screen = await render(
      <HarnessGateClientContext.Provider value={client}>
        <ServersPage />
      </HarnessGateClientContext.Provider>,
    );

    await userEvent.click(page.getByRole("button", { name: "Stop trusting tutoring-prod" }));
    expect(distrust).toHaveBeenCalledExactlyOnceWith({ tool: "ssh", host: "tutoring-prod" });

    await userEvent.click(page.getByRole("button", { name: "Revoke" }));
    expect(revokeSession).toHaveBeenCalledExactlyOnceWith("t1");
    await expect.element(page.getByText("allowed for session")).toBeVisible();
    expect(page.getByText("KAS-042 production smoke").all()).toHaveLength(2);
  });
});
