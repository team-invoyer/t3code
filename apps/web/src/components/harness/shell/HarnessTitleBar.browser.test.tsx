import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";

// Desktop detection runs when `~/env` loads, as it does after the real preload script.
vi.hoisted(() => {
  window.desktopBridge = new Proxy({}, { get: () => () => null }) as never;
});

import { SessionHeader } from "../session/SessionHeader";
import { HarnessSidebar } from "./HarnessSidebar";
import { HarnessTopBar } from "./HarnessTopBar";

const region = (element: Element | null) =>
  getComputedStyle(element!).getPropertyValue("-webkit-app-region");

it("moves the desktop window by its title bars but not by their controls", async () => {
  await page.viewport(1280, 800);
  await using screen = await render(
    <div className="flex h-dvh">
      <div className="flex w-60 flex-col">
        <HarnessSidebar hostLabel="MacBook Pro" titlebarInset />
      </div>
      <div className="flex grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title="Sessions" action={<button type="button">New task</button>} />
        <SessionHeader
          session={{
            environmentId: EnvironmentId.make("env-1"),
            ticketCode: "JKLM-596",
            ticketTitle: "Harness hello",
            branch: "chore/JKLM-596-harness-hello",
            pullRequest: null,
          }}
          stage="coding"
          stageShown
          tab="chat"
          onTabChange={() => {}}
          railShown
          alert={null}
          onToggleRail={() => {}}
          panel={{ open: false, shortcutLabel: null, onToggle: () => {} }}
          invoyerUrl="https://invoyer.cloud/projects/a?ticket=b"
        />
      </div>
    </div>,
  );
  const topBar = screen.container.querySelector("[data-harness-topbar]")!;
  const sessionBar = screen.container.querySelector("[data-harness-session-header]")!;
  expect(region(topBar)).toBe("drag");
  expect(region(sessionBar)).toBe("drag");
  expect(region(screen.container.querySelector("[data-harness-sidebar-title]"))).toBe("drag");

  // The gap between the window's top edge and the bars.
  const { left, width } = topBar.getBoundingClientRect();
  expect(region(document.elementFromPoint(left + width / 2, 1))).toBe("drag");
  expect(region(document.elementFromPoint(100, 1))).toBe("drag");

  const controls = [
    ...topBar.querySelectorAll("button"),
    ...sessionBar.querySelectorAll("button, a"),
  ];
  // Search and the action; three tabs, the Ticket toggle, the link to Invoyer and the panel's.
  expect(controls).toHaveLength(8);
  for (const control of controls) expect(region(control)).toBe("no-drag");
  expect(region(screen.container.querySelector('[data-harness-nav="today"]'))).not.toBe("drag");
});
