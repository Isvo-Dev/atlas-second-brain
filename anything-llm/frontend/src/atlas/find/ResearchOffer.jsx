import React from "react";
import { useNavigate } from "react-router-dom";
import paths from "@/utils/paths";
import { askedTopic } from "./findView.mjs";

/** Above the message box: who asks for research can go to the page for it, with the topic filled in. Nothing is sent yet. */
export default function ResearchOffer({ text, slug }) {
  const navigate = useNavigate();
  const topic = askedTopic(text);
  if (!topic) return null;
  return (
    <div
      className="atlas-notice atlas-draft-notice"
      role="status"
      data-testid="atlas-research-offer"
    >
      <p className="atlas-draft-notice-text">
        Click “Research this” to look on the internet for papers, podcasts and
        videos about “{topic}”. Press Enter to ask this chat as usual.
      </p>
      <button
        type="button"
        className="atlas-btn atlas-btn-primary"
        onClick={() =>
          navigate(paths.find(), { state: { workspace: slug, topic } })
        }
        data-testid="atlas-research-open"
      >
        Research this
      </button>
    </div>
  );
}
