import type { HarnessGateHost } from "@t3tools/contracts/harnessGate";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { expectTimeFormatFollowed } from "../../../../test/timeFormat";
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
              command: "ssh forge@linden.example 'df -h'",
              hosts: ["forge@linden.example"],
              status: "allowed_for_session",
              reason: null,
              at: 1_766_100_000_000,
            },
          ],
          trusted: [
            { tool: "ssh", host: "forge@linden.example" },
            { tool: "ssh", host: "tutoring-prod" },
          ],
          allows: [{ threadId: "t1", tool: "ssh", host: "forge@linden.example" }],
        },
      },
      distrust,
      revokeSession,
      sessionTitle: (threadId) => (threadId === "t1" ? "ABC-042 production smoke" : null),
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
    expect(page.getByText("ABC-042 production smoke").all()).toHaveLength(2);
  });

  it("shows when a command ran in the chosen time format, inside its column", () =>
    expectTimeFormatFollowed(async () => {
      using _clock = { [Symbol.dispose]: () => void vi.useRealTimers() };
      vi.setSystemTime(new Date("2026-12-22T14:00:00"));
      const row = {
        threadId: "t1",
        command: "ssh forge@linden.example uptime",
        hosts: ["forge@linden.example"],
        status: "denied",
        reason: null,
        at: Date.parse("2026-12-22T12:48:00"),
      } as const;
      const client: HarnessGateClient = {
        snapshot: { kind: "ready", value: { log: [row], trusted: [], allows: [] } },
        distrust: async () => undefined,
        revokeSession: async () => undefined,
        sessionTitle: () => null,
      };
      await using screen = await render(
        <HarnessGateClientContext.Provider value={client}>
          <ServersPage />
        </HarnessGateClientContext.Provider>,
      );
      // Nobody knows its chat any more; its id tells the owner nothing.
      expect(screen.container.textContent).toContain("Deleted chat");
      expect(screen.getByText("t1", { exact: true }).query()).toBeNull();
      const time = [...screen.container.querySelectorAll("span")].find((span) =>
        /^\d+:\d\d/.test(span.textContent ?? ""),
      );
      if (time === undefined) throw new Error("No time on the row");
      const text = document.createRange();
      text.selectNodeContents(time);
      expect(text.getClientRects()).toHaveLength(1);
      expect(text.getBoundingClientRect().width).toBeLessThanOrEqual(time.clientWidth);
      return time.textContent;
    }));
});
