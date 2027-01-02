import { RegistryContext } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";

import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { chromeMirror, ChromeMirrorProvider } from "../HarnessDataProviders";
import { useChromeMirror } from "./LiveChromeMirror";

function Picture() {
  return <p>{useChromeMirror(7).status}</p>;
}

it.each([
  ["/mac-b/chat", MAC_B],
  ["/mac-a/chat", MAC_A],
  // Outside a chat it is the computer the page shows.
  ["/smoke", MAC_A],
])("the picture at %s comes from the Chrome of %s", async (path, environmentId) => {
  const registry = knownComputers({ a: "connected", b: "connected" });
  using subscribe = vi.spyOn(registry, "subscribe").mockReturnValue(() => {});
  const root = createRootRoute({
    component: () => (
      <ChromeMirrorProvider environmentId={MAC_A}>
        <Outlet />
      </ChromeMirrorProvider>
    ),
  });
  const child = (to: "/$environmentId/$threadId" | "/smoke") =>
    createRoute({ getParentRoute: () => root, path: to, component: Picture });
  const router = createRouter({
    routeTree: root.addChildren([child("/$environmentId/$threadId"), child("/smoke")]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  // Its own router: the test's one has no chat route.
  await using _screen = await render(
    <RegistryContext value={registry}>
      <RouterProvider router={router as never} />
    </RegistryContext>,
    { router: false },
  );
  await vi.waitFor(() =>
    expect(subscribe.mock.calls.map(([atom]) => atom)).toContain(
      chromeMirror({ environmentId, input: { tabId: 7 } }),
    ),
  );
  const other = environmentId === MAC_A ? MAC_B : MAC_A;
  expect(subscribe.mock.calls.map(([atom]) => atom)).not.toContain(
    chromeMirror({ environmentId: other, input: { tabId: 7 } }),
  );
});
