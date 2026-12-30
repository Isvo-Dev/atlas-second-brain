import { useMemo } from "react";
import { ArrowElbowDownRight } from "@phosphor-icons/react";
import { useAtlas } from "@/atlas/AtlasContext";
import {
  citedSources,
  useCitedDocs,
} from "@/components/WorkspaceChat/ChatContainer/ChatHistory/Citation";
import {
  PROMPT_INPUT_ID,
  readDraft,
} from "@/components/WorkspaceChat/ChatContainer/PromptInput";
import { nextQuestions, placed } from "./suggestions.mjs";
import "./nextQuestions.css";

/**
 * Suggestions under the last answer. Choosing one puts it into the message
 * box, where it can still be changed. It is never sent from here.
 * @param {object[]} props.history - the messages of this chat
 * @param {function} props.onChoose - gets the text and write mode for the message box
 */
export default function NextQuestions({ history, workspaceSlug, onChoose }) {
  const { docsMetaBySlug } = useAtlas();
  const answer = history.at(-1);
  const isFinished =
    answer?.role === "assistant" &&
    !!answer.chatId &&
    !!answer.content &&
    !answer.pending &&
    !answer.animate &&
    !answer.error;
  const sources = isFinished ? answer.sources : null;
  const docsOf = useCitedDocs(sources ?? [], workspaceSlug);

  const questions = useMemo(() => {
    if (!sources?.length) return [];
    const asked = history.findLast(({ role }) => role === "user")?.content;
    return nextQuestions(citedSources(sources, docsOf), asked);
  }, [sources, docsMetaBySlug]);

  function choose(question) {
    onChoose(placed(readDraft(), question, questions));
    document.getElementById(PROMPT_INPUT_ID)?.focus();
  }

  if (questions.length === 0) return null;
  return (
    <section
      className="atlas-next"
      aria-labelledby="atlas-next-title"
      data-testid="atlas-next-questions"
    >
      <h2 id="atlas-next-title" className="atlas-meta">
        You could ask next
      </h2>
      <ul>
        {questions.map((question) => (
          <li key={question}>
            <button
              type="button"
              className="atlas-btn atlas-btn-quiet"
              onClick={() => choose(question)}
              title="Put this question into the message box"
            >
              <ArrowElbowDownRight size={16} aria-hidden="true" />
              <span dir="auto">{question}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
