import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import type { ChromeMirrorEvent } from "@t3tools/contracts/harnessChrome";

import { act, render } from "../../../../test/render";
import { ChromeMirrorSourceContext, type ChromeMirrorSource } from "./LiveChromeMirror";
import { SessionSmokeTab } from "./SessionSmokeTab";
import { SmokeRunPage } from "./SmokeRunPage";
import { SMOKE_RUN_SESSION_FIXTURE, smokeRunFixture } from "./smokeData";

const stepState = (container: HTMLElement, n: number) =>
  container.querySelector(`[data-smoke-step="${n}"]`)?.getAttribute("data-state");

const BROWSER_CHOICE = /headless|built-in|in-app|playwright|preview browser/i;

/** Every control a user could pick a browser with: none may offer anything but their Chrome. */
function controlNames(container: HTMLElement) {
  return [
    ...container.querySelectorAll<HTMLElement>(
      'button, a, input, select, option, [role="radio"], [role="option"], [role="menuitem"], [role="switch"]',
    ),
  ].map((element) =>
    [element.textContent, element.getAttribute("aria-label"), element.getAttribute("placeholder")]
      .filter(Boolean)
      .join(" "),
  );
}

/** Paper's desktop frame, so the step list and the live view sit side by side. */
async function desktopViewport(): Promise<AsyncDisposable> {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

describe("Resolver smoke", () => {
  it("answers the current step with clicks only", async () => {
    await using _viewport = await desktopViewport();
    await using screen = await render(<SessionSmokeTab run={SMOKE_RUN_SESSION_FIXTURE} />);
    const current = page.getByRole("region", { name: "Current step" });
    await expect
      .element(current.getByRole("heading", { name: "Invoice PDF shows both VAT rates" }))
      .toBeVisible();
    expect(stepState(screen.container, 5)).toBe("asking");
    // No typed approval anywhere: the only text field is the feedback note, and only after a click.
    expect(screen.container.querySelectorAll("input, textarea")).toHaveLength(0);

    await userEvent.click(current.getByRole("button", { name: "Feedback", exact: true }));
    const note = page.getByRole("textbox", { name: "What is wrong?" });
    await userEvent.fill(note, "Invoice shows the old logo");
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    expect(stepState(screen.container, 5)).toBe("feedback");
    await expect.element(page.getByText("Invoice shows the old logo")).toBeVisible();

    await userEvent.click(current.getByRole("button", { name: "Pass", exact: true }));
    expect(stepState(screen.container, 5)).toBe("pass");
    expect(stepState(screen.container, 6)).toBe("asking");
    // The next step has no result yet, so there is nothing to answer.
    await expect.element(current.getByRole("button", { name: "Pass", exact: true })).toBeDisabled();
  });

  it("asks for the final smoke-pass as a click once every step passed", async () => {
    await using _viewport = await desktopViewport();
    await using screen = await render(
      <SessionSmokeTab
        run={{
          ...SMOKE_RUN_SESSION_FIXTURE,
          steps: SMOKE_RUN_SESSION_FIXTURE.steps.map((step) => ({ ...step, state: "pass" })),
          current: null,
        }}
      />,
    );
    await expect.element(page.getByText("smoke-pass 8c41e02")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Yes, PASS" }));
    await expect.element(page.getByText("Your answer: PASS.")).toBeVisible();
    expect(screen.container.querySelectorAll("input, textarea")).toHaveLength(0);
  });

  it("offers no headless or built-in browser anywhere", async () => {
    await using _viewport = await desktopViewport();
    for (const ui of [
      <SessionSmokeTab key="tab" run={SMOKE_RUN_SESSION_FIXTURE} />,
      <SmokeRunPage key="run" run={smokeRunFixture("7c2e91a4")!} />,
      <SmokeRunPage key="offline" run={smokeRunFixture("7c2e91a4-offline")!} />,
    ]) {
      await using screen = await render(ui);
      await expect
        .element(page.getByRole("region", { name: "Your Chrome · headed" }))
        .toBeVisible();
      for (const name of controlNames(screen.container)) expect(name).not.toMatch(BROWSER_CHOICE);
    }
  });

  it("blocks the run without Chrome and offers no fallback", async () => {
    await using _viewport = await desktopViewport();
    await using screen = await render(<SmokeRunPage run={smokeRunFixture("7c2e91a4-offline")!} />);
    await expect
      .element(
        page
          .getByRole("alert")
          .getByText("Your Chrome isn't connected. Testing steps only run in your real Chrome."),
      )
      .toBeVisible();
    expect(stepState(screen.container, 8)).toBe("paused");
    await expect.element(page.getByText("No live view. Step 8 has not run.")).toBeVisible();
    expect(page.getByRole("button", { name: "Pass", exact: true }).elements()).toHaveLength(0);
    const buttons = [...screen.container.querySelectorAll("button")].map(
      (button) => button.getAttribute("aria-label") ?? button.textContent,
    );
    expect(buttons).toEqual(["Search", "Reconnect Chrome", "How to connect"]);
  });

  it("shows no ticket rail on a smoke run", async () => {
    await using _viewport = await desktopViewport();
    await using screen = await render(<SmokeRunPage run={smokeRunFixture("7c2e91a4")!} />);
    await expect.element(page.getByText("Does step 8 pass?")).toBeVisible();
    expect(screen.container.querySelector("[data-harness-session-rail]")).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Pass", exact: true }));
    expect(stepState(screen.container, 8)).toBe("pass");
  });
});

/** A fake `harnessChrome.mirror` stream: records each viewer and whether it is still subscribed. */
function fakeMirror() {
  const viewers: Array<{
    tabId: number;
    onEvent: (event: ChromeMirrorEvent) => void;
    on: boolean;
  }> = [];
  const source: ChromeMirrorSource = (tabId, onEvent) => {
    const viewer = { tabId, onEvent, on: true };
    viewers.push(viewer);
    return () => {
      viewer.on = false;
    };
  };
  const live = () => viewers.filter((viewer) => viewer.on);
  const emit = (event: ChromeMirrorEvent) =>
    act(() => live().forEach((viewer) => viewer.onEvent(event)));
  return { source, viewers, live, emit };
}

const FRAME: ChromeMirrorEvent = {
  _tag: "frame",
  jpeg: "QUJDRA==",
  url: "https://invoyer-rs.test/companies/create",
  title: "Create company",
};

const runWithMirror = (mirror: ReturnType<typeof fakeMirror>) => (
  <ChromeMirrorSourceContext value={mirror.source}>
    <SmokeRunPage run={smokeRunFixture("7c2e91a4")!} />
  </ChromeMirrorSourceContext>
);

async function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  await act(() => document.dispatchEvent(new Event("visibilitychange")));
}

describe("Live Chrome mirror", () => {
  it("shows the frames of the run's tab, view-only, and stops on unmount", async () => {
    await using _viewport = await desktopViewport();
    const mirror = fakeMirror();
    await using screen = await render(runWithMirror(mirror));
    await expect.element(page.getByText("Connecting to your Chrome…")).toBeVisible();
    expect(mirror.live().map((viewer) => viewer.tabId)).toEqual([3]);

    await mirror.emit(FRAME);
    const image = page.getByRole("img", { name: "Create company" });
    await expect.element(image).toHaveAttribute("src", "data:image/jpeg;base64,QUJDRA==");
    const frame = screen.container.querySelector("[data-harness-chrome-mirror]")!;
    expect(frame.getAttribute("data-harness-chrome-mirror")).toBe("live");
    // View-only: nothing in the mirror takes a click.
    expect(frame.querySelectorAll("button, a, input, [tabindex]")).toHaveLength(0);
    expect(getComputedStyle(image.element()).pointerEvents).toBe("none");

    await screen.unmount();
    expect(mirror.live()).toHaveLength(0);
  });

  it("keeps the last frame dimmed while paused and says when Chrome is away", async () => {
    await using _viewport = await desktopViewport();
    const mirror = fakeMirror();
    await using _screen = await render(runWithMirror(mirror));
    await mirror.emit(FRAME);
    await mirror.emit({ _tag: "state", state: "paused" });
    await expect.element(page.getByText("Paused", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("img", { name: "Create company" })).toBeVisible();

    await mirror.emit({ _tag: "state", state: "unavailable" });
    await expect
      .element(page.getByText("The Resolver extension in your Chrome is not connected."))
      .toBeVisible();
    expect(page.getByRole("img", { name: "Create company" }).elements()).toHaveLength(0);
  });

  it("asks for no frames while the page is hidden", async () => {
    await using _viewport = await desktopViewport();
    const mirror = fakeMirror();
    await using _screen = await render(runWithMirror(mirror));
    expect(mirror.live()).toHaveLength(1);
    try {
      await setVisibility("hidden");
      expect(mirror.live()).toHaveLength(0);
      await setVisibility("visible");
      expect(mirror.live()).toHaveLength(1);
      expect(mirror.viewers).toHaveLength(2);
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
  });

  it("never shows the previous tab's frame for a new tab", async () => {
    await using _viewport = await desktopViewport();
    const mirror = fakeMirror();
    const run = smokeRunFixture("7c2e91a4")!;
    const withTab = (tab: number) => (
      <ChromeMirrorSourceContext value={mirror.source}>
        <SmokeRunPage run={{ ...run, capture: { url: run.capture!.url, tab } }} />
      </ChromeMirrorSourceContext>
    );
    await using screen = await render(withTab(3));
    await mirror.emit(FRAME);
    await expect.element(page.getByRole("img", { name: "Create company" })).toBeVisible();
    await screen.rerender(withTab(4));
    await expect.element(page.getByText("Connecting to your Chrome…")).toBeVisible();
    expect(page.getByRole("img", { name: "Create company" }).elements()).toHaveLength(0);
    expect(mirror.live().map((viewer) => viewer.tabId)).toEqual([4]);
  });

  it("watches nothing when Chrome is not connected", async () => {
    await using _viewport = await desktopViewport();
    const mirror = fakeMirror();
    await using _screen = await render(
      <ChromeMirrorSourceContext value={mirror.source}>
        <SmokeRunPage run={smokeRunFixture("7c2e91a4-offline")!} />
      </ChromeMirrorSourceContext>,
    );
    await expect.element(page.getByText("No live view. Step 8 has not run.")).toBeVisible();
    expect(mirror.viewers).toHaveLength(0);
  });
});
