import { useEffect, useState, useRef } from "react";
import SystemPromptVariable from "@/models/systemPromptVariable";
import { Link, useSearchParams } from "react-router-dom";
import paths from "@/utils/paths";
import ChatPromptHistory from "./ChatPromptHistory";
import System from "@/models/system";
import { useAutosaveForm } from "@/components/AutosaveForm";
import Field from "../../Field";

export default function ChatPromptSettings({ workspace }) {
  const { markDirty, save } = useAutosaveForm();
  const [searchParams] = useSearchParams();
  const [prompt, setPrompt] = useState(workspace?.openAiPrompt ?? "");
  const [defaultPrompt, setDefaultPrompt] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [variables, setVariables] = useState([]);
  const promptRef = useRef(null);

  useEffect(() => {
    // When the server cannot read them, its answer has no list at all.
    SystemPromptVariable.getAll().then(({ variables }) =>
      setVariables(Array.isArray(variables) ? variables : [])
    );
    System.fetchDefaultSystemPrompt().then(({ defaultSystemPrompt }) => {
      if (!defaultSystemPrompt) return;
      setDefaultPrompt(defaultSystemPrompt);
      if (!workspace?.openAiPrompt)
        setPrompt((current) => current || defaultSystemPrompt);
    });
  }, []);

  useEffect(() => {
    if (searchParams.get("action") !== "focus-system-prompt") return;
    const { length } = promptRef.current.value;
    promptRef.current.focus();
    promptRef.current.setSelectionRange(length, length);
  }, [searchParams]);

  function replacePrompt(text) {
    setPrompt(text);
    markDirty("openAiPrompt");
    save();
  }

  return (
    <Field
      id="atlas-ws-instructions"
      name="openAiPrompt"
      label="Instructions for Atlas"
      help="Tell Atlas how to answer here, for example how long, in which language or for whom. The text that is already there works well."
    >
      <textarea
        ref={promptRef}
        id="atlas-ws-instructions"
        name="openAiPrompt"
        rows={6}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        className="atlas-input atlas-ws-text"
        aria-describedby="atlas-ws-instructions-help"
      />
      <div className="atlas-set-actions">
        {defaultPrompt && prompt.trim() !== defaultPrompt.trim() && (
          <button
            type="button"
            className="atlas-btn"
            onClick={() => replacePrompt(defaultPrompt)}
          >
            Use the standard text
          </button>
        )}
        <button
          type="button"
          className="atlas-btn"
          onClick={() => setShowHistory(true)}
        >
          Earlier versions
        </button>
      </div>
      {variables.length > 0 && (
        <p className="atlas-help">
          Atlas fills in words between braces, such as{" "}
          {variables
            .slice(0, 3)
            .map(({ key }) => `{${key}}`)
            .join(", ")}
          .{" "}
          <Link
            to={paths.settings.systemPromptVariables()}
            className="underline"
          >
            See all of them
          </Link>
        </p>
      )}
      {showHistory && (
        <ChatPromptHistory
          workspaceSlug={workspace.slug}
          onRestore={(text) => {
            replacePrompt(text);
            setShowHistory(false);
          }}
          onClose={() => setShowHistory(false)}
        />
      )}
    </Field>
  );
}
