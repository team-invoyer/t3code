import type { ReactNode } from "react";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { Pressable } from "react-native";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText } from "./AppText";
import { cn } from "../../lib/cn";
import { type AnswerPress, useAnswerPress } from "./useAnswerPress";

export interface ButtonProps {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  /** A mark that is not a system symbol, such as a provider's logo; shown in place of `icon`. */
  readonly leading?: ReactNode;
  readonly onPress: () => void;
  /**
   * What a press on it answers, allows, puts live or writes to Invoyer: give it the question's id.
   * Then a press counts only on a button that has stood still.
   */
  readonly answers?: string | undefined;
  readonly disabled?: boolean;
  readonly accessibilityHint?: string;
  readonly loading?: boolean;
  /** `quiet` is a main action that must not compete with the screen's `primary` one. */
  readonly tone?: "primary" | "quiet" | "secondary" | "danger" | "text" | "muted" | "contrast";
  readonly fullWidth?: boolean;
  /** `narrow` is `compact` for one of several in a row, and takes its share of the row's width. */
  readonly size?: "default" | "compact" | "narrow";
}

const SIZE_CLASS_NAMES = {
  default: "min-h-[44px] px-6 android:min-h-[48px]",
  compact: "min-h-10 px-5",
  narrow: "min-h-10 grow px-3",
} as const;

const TONE_CLASS_NAMES = {
  contrast: ["bg-foreground", "text-screen"],
  primary: ["bg-primary", "text-primary-foreground"],
  quiet: ["bg-primary/10", "text-primary-text"],
  secondary: ["bg-secondary", "text-secondary-foreground"],
  danger: ["bg-danger", "text-danger-foreground"],
  text: ["bg-transparent", "text-primary-text"],
  muted: ["bg-transparent", "text-foreground-secondary"],
} as const;

export function Button({ answers, ...props }: ButtonProps) {
  return answers === undefined ? (
    <PlainButton {...props} />
  ) : (
    <AnswerButton {...props} answers={answers} />
  );
}

function AnswerButton({ answers, ...props }: ButtonProps & { readonly answers: string }) {
  const { press, ...answer } = useAnswerPress(answers, props.onPress);
  return <PlainButton {...props} onPress={press} answer={answer} />;
}

function PlainButton(
  props: Omit<ButtonProps, "answers"> & { readonly answer?: AnswerPress | undefined },
) {
  const [containerClassName, labelClassName] = TONE_CLASS_NAMES[props.tone ?? "secondary"];
  const disabled = Boolean(props.disabled || props.loading);
  const forget = props.answer?.forget;
  return (
    <Pressable
      ref={props.answer?.ref}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled, busy: Boolean(props.loading) }}
      disabled={disabled}
      onPressIn={props.answer?.begin}
      // Told just before the press that the same finger makes, so only after it.
      onPressOut={forget && (() => queueMicrotask(forget))}
      onPress={props.onPress}
      className={cn(
        "flex-row items-center justify-center gap-2 rounded-full active:opacity-70",
        SIZE_CLASS_NAMES[props.size ?? "default"],
        props.fullWidth ? "w-full" : "self-start",
        disabled ? "bg-subtle-strong" : containerClassName,
        props.disabled && "opacity-50",
      )}
    >
      {props.loading ? (
        <AppActivityIndicator colorClassName="accent-foreground-muted" />
      ) : props.leading ? (
        props.leading
      ) : props.icon ? (
        <SymbolView
          name={props.icon}
          size={18}
          tintColorClassName={
            disabled ? "accent-foreground-muted" : labelClassName.replace("text-", "accent-")
          }
        />
      ) : null}
      <AppText
        className={cn(
          "min-w-0 shrink text-center font-t3-medium",
          disabled ? "text-foreground-muted" : labelClassName,
        )}
      >
        {props.label}
      </AppText>
    </Pressable>
  );
}
