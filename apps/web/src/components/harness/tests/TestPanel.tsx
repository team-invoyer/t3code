import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ticketChat } from "@t3tools/client-runtime/harness/computers";
import type { TestAt } from "@t3tools/client-runtime/harness/tests";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DeviceSession } from "@t3tools/contracts/device";
import { useGT } from "gt-react";
import { use } from "react";

import { openDeviceSetupDialog } from "~/components/chat/ChatOverlayHosts";
import { needsDeviceSetup } from "~/components/chat/useRightPanelActions";
import { useRightPanelStore } from "~/rightPanelStore";
import { deviceEnvironment, readLoadedDeviceState } from "~/state/device";
import { useEnvironmentQuery } from "~/state/query";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import { useComputers } from "../computers";
import { useChatStep } from "../steps/nextSteps";
import { StepActions } from "../steps/stepActions";
import { useRecordVisit } from "../useRecordVisit";
import { writeIntoChat } from "./KeptRemark";
import type { TestPlace } from "./TestPictures";
import { answerTest, takeBackTest, testQuery, testsAtom } from "./testsData";
import { TestView } from "./TestView";
import type { SimulatorPanel } from "./useOpenSimulator";
import type { SendTestAnswer } from "./useTestAnswer";

/** The device panel of the chat that asks about a test. */
function useSimulatorPanel(
  environmentId: EnvironmentId,
  chat: ScopedThreadRef | null,
  showChat: ((chat: ScopedThreadRef) => void) | null,
): SimulatorPanel | null {
  const registry = use(RegistryContext);
  const open = useAtomCommand(deviceEnvironment.open, { reportFailure: false });
  const act = useAtomCommand(deviceEnvironment.action, { reportFailure: false });
  if (chat === null) return null;
  return {
    setUpFirst: () => {
      const settings = registry.get(environmentServerConfigsAtom).get(environmentId)?.settings;
      const needed = needsDeviceSetup(readLoadedDeviceState(environmentId), settings ?? null);
      if (needed) {
        showChat?.(chat);
        openDeviceSetupDialog(scopedThreadKey(chat));
      }
      return needed;
    },
    open: (input) => open({ environmentId, input }),
    act: (input) => act({ environmentId, input }),
    show: ({ deviceId, hostId, platform }: DeviceSession, name) => {
      useRightPanelStore.getState().openDevice(chat, { hostId, deviceId, platform, name });
      showChat?.(chat);
    },
  };
}

/** A ticket's newest test, read from its computer, with the owner's answer. */
export function TestPanel({
  at: { environmentId, test: now },
  place,
  showChat,
  openChat,
}: {
  readonly at: TestAt;
  readonly place: TestPlace;
  /** Leads to the chat, beside which a simulator opens; null where the test is in it. */
  readonly showChat: ((chat: ScopedThreadRef) => void) | null;
  /** Leads to the conversation itself; null in it. */
  readonly openChat: ((chat: ScopedThreadRef) => void) | null;
}) {
  const gt = useGT();
  const { ticket, run, question } = now;
  const read = useEnvironmentQuery(testQuery({ environmentId, input: { ticket, run } }));
  const old = useAtomValue(testsAtom, (all) => all.old.has(environmentId));
  const computer = useComputers().find((entry) => entry.environmentId === environmentId);
  const away = old || computer?.connected === false;
  const mayAnswer = useAtomValue(answerTest.permissionAtom(environmentId));
  const answer = useAtomCommand(answerTest, { reportFailure: false });
  const recordVisit = useRecordVisit();
  const send: SendTestAnswer = async (input) => {
    const result = await answer({ environmentId, input });
    // In its chat it is a visit already.
    if (result._tag === "Success" && question !== null && place === "page") {
      recordVisit(scopeThreadRef(environmentId, question.threadId));
    }
    return result;
  };
  const mayTakeBack = useAtomValue(takeBackTest.permissionAtom(environmentId));
  const takeBack = useAtomCommand(takeBackTest, { reportFailure: false });
  // Answered, the test no longer says which chat asked.
  const ticketsChat = useAtomValue(
    environmentThreadShells.quietThreadShellsAtom,
    (shells) =>
      ticketChat(
        ticket,
        shells.filter((shell) => shell.environmentId === environmentId),
      )?.id ?? null,
  );
  const takeItBack = async () => {
    const result = await takeBack({ environmentId, input: { ticket, run } });
    if (result._tag === "Success" && ticketsChat !== null && place === "page") {
      recordVisit(scopeThreadRef(environmentId, ticketsChat));
    }
    return result;
  };
  const chatId = question?.threadId ?? ticketsChat;
  const chat = chatId === null ? null : scopeThreadRef(environmentId, chatId);
  // In the chat itself the bar over the message box offers it.
  const chatStep = useChatStep(question === null && place === "page" ? chat : null);
  const simulator = useSimulatorPanel(
    environmentId,
    question === null ? null : scopeThreadRef(environmentId, question.threadId),
    showChat,
  );
  return (
    <TestView
      environmentId={environmentId}
      now={now}
      read={read.data}
      error={read.error}
      place={place}
      actions={{
        send: away || !mayAnswer ? null : send,
        takeBack: away || !mayTakeBack ? null : takeItBack,
        off: away
          ? computer === undefined
            ? gt`Not connected`
            : gt`${{ computer: computer.name }} is not connected.`
          : mayAnswer
            ? null
            : gt`This window may only read. Pair it again with full access.`,
        simulator: away ? null : simulator,
        openChat: chat === null || openChat === null ? null : () => openChat(chat),
        toChat:
          chat === null
            ? null
            : (text) => {
                writeIntoChat(chat, text);
                openChat?.(chat);
              },
        goOn:
          chat === null ||
          chatStep?.step.kind !== "none" ||
          chatStep.step.parked !== true ? null : (
            <StepActions
              key={`${chat.threadId} ${chatStep.since}`}
              threadRef={chat}
              chat={chatStep}
              place="chat"
            />
          ),
      }}
    />
  );
}
