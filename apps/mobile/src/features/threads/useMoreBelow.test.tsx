import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useMoreBelow } from "./useMoreBelow";

it("says that a box hides text below until its end was scrolled to", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const scrolls: number[] = [];
  let current: ReturnType<typeof useMoreBelow>;
  function Probe() {
    current = useMoreBelow((y) => scrolls.push(y));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  const draw = (part: Parameters<typeof current.place>[0]) => act(() => current.place(part));

  draw({ content: 160 });
  draw({ height: 160 });
  expect(current!.more).toBeNull();

  draw({ content: 400 });
  current!.more?.();
  expect(scrolls).toEqual([140]);

  draw({ offset: 140 });
  expect(current!.more).not.toBeNull();
  draw({ offset: 239.5 });
  expect(current!.more).toBeNull();
  await act(async () => root.unmount());
});
