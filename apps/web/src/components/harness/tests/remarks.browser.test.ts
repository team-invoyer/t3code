import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { MAC_A, MAC_B } from "../../../../test/computers";
import { clearCommentDrafts, commentDraftAtom } from "../ticket/commentDrafts";
import { dropOwed, owedAtom } from "../live/owed";
import { clearRemarks, remarkAtom, tooLateAtom } from "./remarks";

it("a computer that is removed takes the owner's unsent words with it, and no other's", () => {
  localStorage.clear();
  const registry = AtomRegistry.make();
  const words = { text: "The filter is empty.", asked: "question-1", writing: true };
  const draft = { text: "It is live.", post: { kind: "idle" } } as const;
  for (const computer of [MAC_A, MAC_B]) {
    registry.set(remarkAtom(computer, "ABC-1"), words);
    registry.set(commentDraftAtom(computer, "ABC-1"), draft);
  }
  const late = { text: "Too late.", run: "run-1", asked: RuntimeRequestId.make("question-1") };
  registry.set(tooLateAtom(MAC_A, "ABC-1"), late);
  registry.set(tooLateAtom(MAC_B, "ABC-1"), late);
  registry.set(owedAtom, [MAC_A, MAC_B]);
  clearRemarks(registry, MAC_B);
  clearCommentDrafts(registry, MAC_B);
  dropOwed(registry, MAC_B);
  expect(registry.get(owedAtom)).toEqual([MAC_A]);
  expect(registry.get(tooLateAtom(MAC_A, "ABC-1"))).toEqual(late);
  expect(registry.get(tooLateAtom(MAC_B, "ABC-1"))).toBeNull();
  const left = (computer: typeof MAC_A) => [
    registry.get(remarkAtom(computer, "ABC-1")).text,
    registry.get(commentDraftAtom(computer, "ABC-1")).text,
  ];
  expect(left(MAC_A)).toEqual([words.text, draft.text]);
  expect(left(MAC_B)).toEqual(["", ""]);
  expect(localStorage.getItem("resolver:not-right:v2")).not.toContain("mac-b");
  registry.dispose();
  localStorage.clear();
});
