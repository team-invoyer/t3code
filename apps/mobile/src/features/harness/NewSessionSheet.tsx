import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { Computer } from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { harnessTaskCode } from "@t3tools/contracts/harnessTools";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { SheetHeader } from "../../components/ui/SheetHeader";
import {
  computersAtom,
  continueSession,
  startChoicesAtom,
  ticketHomeAtom,
} from "../../state/harness";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useDebouncedValue } from "../../state/queries";
import { useAtomCommand } from "../../state/use-atom-command";
import { useConnectionsReady } from "../../state/workspace";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useNewSession } from "./useNewSession";

/** Opens a ticket's chat, or starts one on the computer the owner picks. */
export function NewSessionSheet({
  route,
}: StaticScreenProps<
  | {
      /** Fills in the code, from its ticket. */
      readonly code: string;
    }
  | undefined
>) {
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const connectionsReady = useConnectionsReady();
  const computers = useAtomValue(computersAtom);
  const lastUsed = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.lastSessionEnvironmentId ?? null)
      : null,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [typed, setTyped] = useState(route.params?.code ?? "");
  const [submitted, setSubmitted] = useState(false);

  const code = harnessTaskCode(typed);
  const open = (environmentId: EnvironmentId, threadId: string) =>
    selectDetail({ name: "Thread", params: { environmentId: String(environmentId), threadId } });
  const session = useNewSession(
    { code, settledCode: useDebouncedValue(code, 300) },
    {
      ticketHomeAtom,
      startChoicesAtom,
      lastUsed,
      continueSession: useAtomCommand(continueSession, { reportFailure: false }),
      onStarted: (environmentId, threadId) => {
        void savePreferences({ lastSessionEnvironmentId: environmentId });
        // Dismissed meanwhile: the owner is somewhere else, and the chat is in the list.
        if (navigation.isFocused()) open(environmentId, threadId);
      },
    },
  );
  const { home, busy } = session;

  const choiceOf = (computer: Computer) =>
    session.choices?.find((choice) => choice.computer.environmentId === computer.environmentId);
  const status = (computer: Computer): string | undefined => {
    if (!computer.connected) return gt`Not connected`;
    if (session.code === null) return undefined;
    const choice = choiceOf(computer);
    switch (choice?.kind) {
      case undefined:
        return gt`Checking…`;
      case "ready":
        return undefined;
      case "noFolder":
        return gt`No folder for this project`;
      case "notConnected":
        return gt`Not connected`;
      case "failed":
        return choice.detail;
    }
  };

  const whereItIs = () => {
    if (home?.kind === "on") {
      // The button says where it is.
      return home.computer.connected
        ? null
        : gt`Last seen on ${{ computer: home.computer.name }}, which is not connected.`;
    }
    const [only, another] = computers;
    if (only === undefined) return connectionsReady ? gt`Add a computer in Settings first.` : null;
    if (session.code !== null && home === null) return gt`Looking for this ticket…`;
    if (another !== undefined) return null;
    const text = status(only);
    return text === undefined ? null : `${only.name} · ${text}`;
  };
  const where = whereItIs();

  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      header={
        <SheetHeader
          title={gt`New session`}
          onClose={() => navigation.goBack()}
          // Closed meanwhile, the sheet could not say that nothing started.
          dismissDisabled={busy}
        />
      }
      footer={
        home?.kind === "on" ? (
          <Button
            fullWidth
            tone="primary"
            label={gt`Open on ${{ computer: home.computer.name }}`}
            onPress={() => open(home.computer.environmentId, home.threadId)}
          />
        ) : (
          <Button
            fullWidth
            tone="primary"
            answers={`${session.code} ${session.chosen}`}
            label={gt({ context: "verb, starts a session" })`Start`}
            loading={busy}
            disabled={session.start === null}
            onPress={() => session.start?.()}
          />
        )
      }
    >
      <AppTextInput
        className="min-h-12 rounded-xl bg-subtle px-4 text-base"
        accessibilityLabel={gt`Task code`}
        // oxlint-disable-next-line t3code/no-untranslated-copy -- An example task code.
        placeholder="ABC-042"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect={false}
        autoFocus={route.params === undefined}
        spellCheck={false}
        returnKeyType="done"
        editable={!busy}
        value={typed}
        onChangeText={(text) => {
          setTyped(text);
          setSubmitted(false);
        }}
        onSubmitEditing={() => setSubmitted(true)}
      />
      {submitted && code === null ? (
        <ErrorBanner message={gt`Type only a task code, such as ABC-042.`} />
      ) : null}
      {session.error === null ? null : <ErrorBanner message={session.error} />}
      {where === null ? null : (
        <AppText className="text-sm text-foreground-secondary">{where}</AppText>
      )}
      {home?.kind !== "on" && computers.length > 1 ? (
        <ListSection title={gt`Computer`} separated>
          {computers.map((computer) => (
            <ListChoiceRow
              key={computer.environmentId}
              label={computer.name}
              description={status(computer)}
              selected={session.chosen === computer.environmentId}
              disabled={busy || choiceOf(computer)?.kind !== "ready"}
              onPress={() => session.pick(computer.environmentId)}
            />
          ))}
        </ListSection>
      ) : null}
      {session.mayHaveIt.map(({ environmentId, name, connected }) => (
        <Notice
          key={environmentId}
          tone="warning"
          message={
            connected
              ? gt`${{ computer: name }} did not answer and may already have this ticket.`
              : gt`${{ computer: name }} is not connected and may already have this ticket.`
          }
        />
      ))}
      {session.mayHaveIt.length > 0 ? (
        <Button
          fullWidth
          answers={`${session.code} ${session.chosen}`}
          label={gt`Start here anyway`}
          loading={busy}
          disabled={session.startAnyway === null}
          onPress={() => session.startAnyway?.()}
        />
      ) : null}
    </FitSheet>
  );
}
