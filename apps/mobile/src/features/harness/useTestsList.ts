import { useAtomValue } from "@effect/atom-react";
import {
  isBandInHeading,
  testBands,
  testsHeading,
} from "@t3tools/client-runtime/harness/test-card";
import { useMessages } from "gt-react-native";

import { useNowMinuteMs } from "../../lib/clock";
import { computersAtom, testsAtom } from "../../state/harness";

/** All tests in their bands, and what is said over them. */
export function useTestsList() {
  const m = useMessages();
  const { tests, read, old } = useAtomValue(testsAtom);
  const known = useAtomValue(computersAtom).every(
    ({ environmentId }) => read.has(environmentId) && !old.has(environmentId),
  );
  const bands = testBands(tests, useNowMinuteMs(), m);
  return {
    bands,
    known,
    heading: testsHeading(bands, known, m),
    isBandNamed: isBandInHeading(bands),
  };
}
