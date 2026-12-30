import React, { useRef, useState } from "react";
import { BookmarkSimple, Check, CircleNotch } from "@phosphor-icons/react";
import AnchoredMenu from "@/components/WorkspaceChat/ChatContainer/AnchoredMenu";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import { saveNoteAfterWarning } from "./saveNote";
import { useAtlas } from "./AtlasContext";
import { isGeneralChat, splitWorkspaces } from "./chatScope.mjs";

/**
 * Saves an answer as a note in its workspace. A normal chat has no workspace,
 * so there the button first asks for one.
 */
export default function SaveNoteButton({
  workspace,
  question = "",
  answer = "",
  sources = [],
}) {
  const { refreshWorkspaceDocsMeta } = useAtlas();
  const buttonRef = useRef(null);
  const [saving, setSaving] = useState(false);
  const [savedPath, setSavedPath] = useState(null);
  const [choices, setChoices] = useState(null);
  const inNormalChat = isGeneralChat(workspace);

  if (!workspace?.slug || !answer?.trim()) return null;

  async function handleClick() {
    if (saving) return;
    if (!inNormalChat) return save(workspace);
    if (choices) return setChoices(null);
    const { workspaces } = splitWorkspaces((await Workspace.all()) ?? []);
    if (workspaces.length) return setChoices(workspaces);
    showToast("Create a workspace first. Notes are kept in one.", "info");
  }

  async function save({ slug, name }) {
    setChoices(null);
    setSaving(true);
    try {
      const citations = Array.isArray(sources)
        ? sources.map((s) => ({
            title: s.title || s.name || "Unknown source",
            chunkSource: s.chunkSource || "",
            text: typeof s.text === "string" ? s.text.slice(0, 600) : "",
            score: s.score ?? null,
            workspace: s.workspace,
          }))
        : [];

      const res = await saveNoteAfterWarning(slug, {
        question: question || "",
        answer,
        citations,
      });

      if (!res) return;
      setSavedPath(res?.notePath || res?.path || "03-notes/");
      refreshWorkspaceDocsMeta(slug);
      showToast(
        inNormalChat
          ? `Saved as a note in ${name}`
          : "Saved as a note in this workspace",
        "success"
      );
    } catch (err) {
      showToast(err?.message || "The note could not be saved.", "error");
    } finally {
      setSaving(false);
    }
  }

  const stateKey = saving ? "saving" : savedPath ? "saved" : "idle";

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        onClick={handleClick}
        disabled={saving}
        className="atlas-btn atlas-btn-quiet"
        title={
          savedPath
            ? `Saved to ${savedPath}`
            : inNormalChat
              ? "Save this answer in a workspace"
              : "Save this answer and its sources in this workspace"
        }
        aria-live="polite"
        aria-haspopup={inNormalChat ? "dialog" : undefined}
        aria-expanded={inNormalChat ? Boolean(choices) : undefined}
        data-testid="atlas-save-note-btn"
      >
        <span key={stateKey} className="atlas-save-note-icon">
          {saving ? (
            <CircleNotch size={16} className="animate-spin" />
          ) : savedPath ? (
            <Check size={16} />
          ) : (
            <BookmarkSimple size={16} />
          )}
        </span>
        <span>
          {saving ? "Saving..." : savedPath ? "Saved as note" : "Save as note"}
        </span>
      </button>
      {choices && (
        <AnchoredMenu
          anchorRef={buttonRef}
          label="Save in which workspace?"
          onClose={() => setChoices(null)}
          data-testid="atlas-save-note-menu"
        >
          <div className="atlas-field-label">Save in which workspace?</div>
          {choices.map((choice) => (
            <button
              key={choice.slug}
              type="button"
              className="atlas-menu-item"
              onClick={() => save(choice)}
            >
              {choice.name}
            </button>
          ))}
        </AnchoredMenu>
      )}
    </>
  );
}
