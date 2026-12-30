import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import { useEffect, useState } from "react";
import { Plus, X } from "@phosphor-icons/react";

const MAX_QUESTIONS = 4;

/** Older questions have a separate heading, which is shown as part of the text. */
const questionText = ({ heading, message }) =>
  [heading, message].filter(Boolean).join(" ");

export default function SuggestedChatMessages({ slug }) {
  // null while loading, false when they could not be read.
  const [questions, setQuestions] = useState(null);
  const [hasChanges, setHasChanges] = useState(false);

  useEffect(() => {
    let current = true;
    Workspace.getSuggestedMessages(slug).then((messages) => {
      if (current)
        setQuestions(Array.isArray(messages) && messages.map(questionText));
    });
    return () => {
      current = false;
    };
  }, [slug]);

  function change(next) {
    setQuestions(next);
    setHasChanges(true);
  }

  async function handleSave() {
    const filled = questions.map((text) => text.trim()).filter(Boolean);
    const { success } = await Workspace.setSuggestedMessages(
      slug,
      filled.map((message) => ({ heading: "", message }))
    );
    if (!success) {
      showToast("The questions could not be saved. Try again.", "error");
      return;
    }
    setQuestions(filled);
    setHasChanges(false);
    showToast("Questions saved.", "success");
  }

  return (
    <div className="atlas-ws-field">
      <h2 className="atlas-ws-label">Example questions</h2>
      <p className="atlas-help">
        Shown in an empty chat, to click instead of type. You can add up to{" "}
        {MAX_QUESTIONS}.
      </p>
      {questions === null && <p className="atlas-help">Loading.</p>}
      {questions === false && (
        <p className="atlas-help" role="status">
          The questions could not be read. Open this page again in a moment.
        </p>
      )}
      {questions && (
        <>
          {questions.map((text, index) => (
            <div key={index} className="atlas-ws-line">
              <input
                type="text"
                className="atlas-input"
                aria-label={`Example question ${index + 1}`}
                value={text}
                onChange={(e) =>
                  change(
                    questions.map((old, i) =>
                      i === index ? e.target.value : old
                    )
                  )
                }
              />
              <button
                type="button"
                className="atlas-btn"
                aria-label={`Remove example question ${index + 1}`}
                onClick={() => change(questions.filter((_, i) => i !== index))}
              >
                <X size={14} />
              </button>
            </div>
          ))}
          <div className="atlas-set-actions">
            {questions.length < MAX_QUESTIONS && (
              <button
                type="button"
                className="atlas-btn"
                onClick={() => change([...questions, ""])}
              >
                <Plus size={14} />
                <span>Add a question</span>
              </button>
            )}
            {hasChanges && (
              <button
                type="button"
                className="atlas-btn atlas-btn-primary"
                onClick={handleSave}
              >
                Save questions
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
