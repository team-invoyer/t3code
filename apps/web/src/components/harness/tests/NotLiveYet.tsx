import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  ASK_TO_GO_LIVE,
  ASK_WITH_THE_COMMAND,
  notRightMessage,
} from "@t3tools/client-runtime/harness/step-copy";
import { wrapUpReplyMessageId } from "@t3tools/client-runtime/harness/step-reply";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { use } from "react";

import { steady } from "~/lib/steadyPresses";

import { HarnessPillButton } from "../session/HarnessPillButton";
import { useRests, useTellChat } from "../steps/useTellChat";
import { RemarkField } from "./RemarkField";
import { changeRemark, NO_QUESTION, remarkAtom } from "./remarks";

interface Told {
  readonly chat: ScopedThreadRef;
  readonly onTold: () => void;
}

/** For a live step that stopped: its chat asks the second question again, with the command in it. */
export const AskAgain = (props: Told) => <AskAgainButton key={useRests(props.chat)} {...props} />;

function AskAgainButton({ chat, onTold }: Told) {
  const gt = useGT();
  const { isAsked, tell } = useTellChat(chat, onTold);
  return (
    <HarnessPillButton
      {...steady(`${threadKey(chat)} ask again`)}
      tone="primary"
      className="h-6.5 px-3"
      disabled={tell === null}
      onClick={() => tell?.(ASK_WITH_THE_COMMAND, wrapUpReplyMessageId)}
    >
      {isAsked
        ? gt({ context: "state of a button: the chat was asked" })`Asked`
        : gt({ context: "verb, the chat asks about a command once more" })`Ask me again`}
    </HarnessPillButton>
  );
}

/**
 * The owner said "not live yet", so nothing is asked. "Put it live" has the chat ask again, and what
 * is not right goes there in the owner's words.
 */
export function NotLiveYet({ ticket, chat, onTold }: Told & { readonly ticket: string }) {
  const registry = use(RegistryContext);
  const remark = remarkAtom(chat.environmentId, ticket);
  const { asked, writing } = useAtomValue(remark);
  const rests = useRests(chat);
  /** Asked to go live, what they wrote before stays theirs to send. */
  const told = () => {
    changeRemark(registry, remark, { asked: null, writing: false });
    onTold();
  };
  return writing && asked === NO_QUESTION ? (
    <ChatRemark ticket={ticket} chat={chat} onTold={onTold} />
  ) : (
    <Answers key={rests} ticket={ticket} chat={chat} onTold={told} />
  );
}

/** What is not right, in the owner's words, for a chat that asks nothing. */
export function ChatRemark({ ticket, chat, onTold }: Told & { readonly ticket: string }) {
  const registry = use(RegistryContext);
  const remark = remarkAtom(chat.environmentId, ticket);
  const { text } = useAtomValue(remark);
  const { busy, tell } = useTellChat(chat, () => {
    changeRemark(registry, remark, { text: "", asked: null, writing: false });
    onTold();
  });
  return (
    <div className="flex w-full flex-col gap-2">
      <RemarkField
        about={`${threadKey(chat)} ${ticket} not right`}
        text={text}
        sending={busy}
        onChange={(next) => changeRemark(registry, remark, { text: next })}
        onCancel={() => changeRemark(registry, remark, { writing: false })}
        onSend={tell === null ? null : () => tell(notRightMessage(text))}
      />
    </div>
  );
}

function Answers({ ticket, chat, onTold }: Told & { readonly ticket: string }) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const { isAsked, tell } = useTellChat(chat, onTold);
  const button = "h-8 grow basis-0 justify-center text-harness-nav";
  return (
    <>
      <HarnessPillButton
        className={button}
        disabled={tell === null}
        onClick={() =>
          changeRemark(registry, remarkAtom(chat.environmentId, ticket), {
            asked: NO_QUESTION,
            writing: true,
          })
        }
      >
        {gt`Not right`}
      </HarnessPillButton>
      <HarnessPillButton
        {...steady(`${threadKey(chat)} ${ticket} put it live`)}
        tone="primary"
        className={button}
        disabled={tell === null}
        onClick={() => tell?.(ASK_TO_GO_LIVE, wrapUpReplyMessageId)}
      >
        {isAsked
          ? gt({ context: "state of a button: the chat was asked" })`Asked`
          : gt`Put it live`}
      </HarnessPillButton>
    </>
  );
}
