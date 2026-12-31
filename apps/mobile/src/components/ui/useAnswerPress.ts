import type { ComponentRef } from "react";
import type { View } from "react-native";

import { useScreenSight } from "./useScreenSight";
import { useSteadyPress } from "./useSteadyPress";

/** `useSteadyPress` for a button of this app. */
export const useAnswerPress = (answers: string, onPress: () => void) =>
  useSteadyPress<ComponentRef<typeof View>>(answers, onPress, useScreenSight());

/** What a button that answers adds to a plain one. */
export type AnswerPress = Pick<ReturnType<typeof useAnswerPress>, "ref" | "begin" | "forget">;
