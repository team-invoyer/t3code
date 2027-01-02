import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { UserInputAttachmentAnswerPayload } from "@t3tools/contracts/providerPolicy";
import { questionAnswerEntries } from "@t3tools/shared/questionAnswers";
import { mSource, msg, type M } from "gt-i18n";

import { ownerText } from "@t3tools/shared/ownerText";

export function userInputRequestQuestions(item: OrchestrationV2TurnItem | undefined) {
  return item?.type === "user_input_request" ? item.questions : undefined;
}

export function noneSelectedLabel(resolve: M = mSource) {
  return resolve(msg("None selected"));
}

/** Every question with its answer as they were written, which is what a copy holds. */
export function writtenQuestionAnswers(
  answer: UserInputAttachmentAnswerPayload,
  questions: ReturnType<typeof userInputRequestQuestions>,
  resolve: M = mSource,
) {
  return questionAnswerEntries(answer, questions).map(({ noneSelected, ...entry }) => ({
    ...entry,
    text: noneSelected ? noneSelectedLabel(resolve) : entry.text,
  }));
}

export function getQuestionAnswerHistory(
  answer: UserInputAttachmentAnswerPayload,
  questions: ReturnType<typeof userInputRequestQuestions>,
  resolve: M = mSource,
) {
  /** An option is the agent's words; what the owner typed stays as it is. */
  const isOffered = (id: string, text: string) => {
    const labels = questions
      ?.find((question) => question.id === id)
      ?.options.map(({ label }) => label);
    return (
      labels !== undefined &&
      (labels.includes(text) || text.split(", ").every((part) => labels.includes(part)))
    );
  };
  const entries = writtenQuestionAnswers(answer, questions, resolve).map((entry) => ({
    ...entry,
    question: entry.question === undefined ? undefined : ownerText(entry.question),
    text: isOffered(entry.id, entry.text) ? ownerText(entry.text) : entry.text,
  }));
  const preview =
    entries
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(" · ") ||
    entries.flatMap((entry) => entry.attachments.map((file) => file.name)).join(", ");
  return { entries, preview: preview.replace(/\s+/g, " ").trim() };
}

export function getQuestionTextPreview(answer: UserInputAttachmentAnswerPayload): string {
  return Object.values(answer.questionTextById ?? {})
    .map((text) => ownerText(text).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}
