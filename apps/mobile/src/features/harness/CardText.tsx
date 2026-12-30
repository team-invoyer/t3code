import type { ReactNode } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";

const LARGE_TEXT = 1.5;
/** From here on, what stands side by side at normal sizes goes one below the other. */
export const useLargeText = () => useWindowDimensions().fontScale >= LARGE_TEXT;

/**
 * What a card above the message box says. With large text it scrolls on its own, so that the
 * card's buttons stay on the screen.
 */
export function CardText({
  shareOfScreen = 0.28,
  ...props
}: {
  readonly className?: string;
  /** Beside the header, the message box and the buttons, which large text stacks. */
  readonly shareOfScreen?: number;
  readonly children: ReactNode;
}) {
  const { height } = useWindowDimensions();
  const text = <View className={props.className}>{props.children}</View>;
  return useLargeText() ? (
    <ScrollView
      className="grow-0"
      style={{ maxHeight: height * shareOfScreen }}
      nestedScrollEnabled
      alwaysBounceVertical={false}
    >
      {text}
    </ScrollView>
  ) : (
    text
  );
}
