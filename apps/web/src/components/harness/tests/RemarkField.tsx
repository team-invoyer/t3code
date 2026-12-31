import { useGT } from "gt-react";

import { steady } from "~/lib/steadyPresses";

import { HarnessPillButton } from "../session/HarnessPillButton";

/** Where the owner writes what is not right, wherever they can say so. */
export function RemarkField({
  about,
  text,
  sending,
  onChange,
  onCancel,
  onSend,
}: {
  /** What it answers, for `steady`. */
  readonly about: string;
  readonly text: string;
  readonly sending: boolean;
  readonly onChange: (text: string) => void;
  readonly onCancel: () => void;
  /** Null while nothing can be sent. */
  readonly onSend: (() => void) | null;
}) {
  const gt = useGT();
  return (
    <>
      <textarea
        autoFocus
        className="min-h-20 resize-y rounded-lg border border-input bg-card px-2.5 py-2 text-harness-nav leading-4.5 text-label-primary outline-none placeholder:text-label-tertiary focus:border-primary focus:ring-3 focus:ring-accent-subtle focus:ring-inset"
        aria-label={gt`What is not right`}
        placeholder={gt`What did you see, and what did you expect?`}
        value={text}
        disabled={sending}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="flex gap-2">
        <HarnessPillButton
          className="h-8 grow basis-0 justify-center text-harness-nav"
          disabled={sending}
          onClick={onCancel}
        >
          {gt`Cancel`}
        </HarnessPillButton>
        <HarnessPillButton
          {...steady(about)}
          tone="primary"
          className="h-8 grow basis-0 justify-center text-harness-nav"
          disabled={onSend === null || text.trim() === ""}
          aria-busy={sending}
          onClick={() => onSend?.()}
        >
          {gt({ context: "verb, sends what is not right" })`Send`}
        </HarnessPillButton>
      </div>
    </>
  );
}
