import { Paperclip } from "@phosphor-icons/react";
import { useRef, useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import Workspace from "@/models/workspace";
import {
  ATTACHMENTS_PROCESSED_EVENT,
  PARSED_FILES_UPDATED_EVENT,
  PASTE_ATTACHMENT_EVENT,
  REMOVE_ATTACHMENT_EVENT,
  asAttachments,
  tellNotAdded,
} from "../../DnDWrapper";
import { forgetCopyWithId, moveLateFiles } from "@/atlas/temporary/opening.mjs";
import useUser from "@/hooks/useUser";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import AnchoredMenu from "../../AnchoredMenu";
import ParsedFilesMenu from "./ParsedFilesMenu";

const uploader = () => document.getElementById("dnd-chat-file-uploader");

/** The file picker stays open while a temporary chat replaces the page it came from. The files are for the chat that is there now. */
function takeLateChoice({ target }) {
  const files = [...target.files];
  if (target.isConnected || !files.length) return;
  if (!uploader()) {
    if (!moveLateFiles(asAttachments(files))) tellNotAdded(files);
    return;
  }
  window.dispatchEvent(
    new CustomEvent(PASTE_ATTACHMENT_EVENT, { detail: { files } })
  );
}

/**
 * The paperclip: opens the file picker at once. When the chat already has
 * files, it opens a list of them, with a way to attach another one.
 * Attaching clicks on the hidden DnD file uploader for the user.
 */
export default function AttachItem({
  workspaceSlug = null,
  workspaceThreadSlug = null,
  canAddSources = true,
}) {
  const { user } = useUser();
  const params = useParams();
  const slug = workspaceSlug || params.slug;
  const threadSlug = workspaceThreadSlug ?? params.threadSlug ?? null;
  const buttonRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState([]);
  const [currentTokens, setCurrentTokens] = useState(0);
  const [contextWindow, setContextWindow] = useState(Infinity);
  const [isLoading, setIsLoading] = useState(true);

  const fetchFiles = () => {
    if (!slug) return;
    setIsLoading(true);
    Workspace.getParsedFiles(slug, threadSlug)
      .then(({ files, contextWindow, currentContextTokenCount }) => {
        setFiles(files);
        setContextWindow(contextWindow);
        setCurrentTokens(currentContextTokenCount);
      })
      .finally(() => {
        setIsLoading(false);
      });
  };

  /**
   * Handles the removal of an attachment from the parsed files
   * and triggers a re-fetch of the parsed files.
   * This function handles when the user clicks the X on an Attachment via the AttachmentManager
   * so we need to sync the state in the ParsedFilesMenu picker here.
   */
  async function handleRemoveAttachment(e) {
    const { document } = e.detail;
    if (!document?.id) return;
    const isGone = await Workspace.deleteParsedFiles(slug, [document.id]);
    if (isGone) forgetCopyWithId(document.id);
    fetchFiles();
  }

  function handleClick() {
    if (!files.length) return attachFile();
    if (!open) fetchFiles();
    setOpen(!open);
  }

  function attachFile() {
    setOpen(false);
    const picker = uploader();
    picker?.addEventListener("change", takeLateChoice);
    picker?.click();
  }

  useEffect(() => {
    fetchFiles();
    window.addEventListener(ATTACHMENTS_PROCESSED_EVENT, fetchFiles);
    window.addEventListener(PARSED_FILES_UPDATED_EVENT, fetchFiles);
    window.addEventListener(REMOVE_ATTACHMENT_EVENT, handleRemoveAttachment);
    return () => {
      window.removeEventListener(ATTACHMENTS_PROCESSED_EVENT, fetchFiles);
      window.removeEventListener(PARSED_FILES_UPDATED_EVENT, fetchFiles);
      window.removeEventListener(
        REMOVE_ATTACHMENT_EVENT,
        handleRemoveAttachment
      );
    };
  }, [slug, threadSlug]);

  const canAttach = userCan(user, PERMISSIONS.documentsAttach);
  if (!canAttach && !files.length) return null;

  return (
    <>
      <button
        ref={buttonRef}
        id="attach-item-btn"
        type="button"
        onClick={handleClick}
        aria-label={
          files.length > 0
            ? `Files in this chat: ${files.length}`
            : "Attach a file"
        }
        title={files.length > 0 ? "Files in this chat" : "Attach a file"}
        aria-haspopup={files.length > 0 ? "dialog" : undefined}
        aria-expanded={files.length > 0 ? open : undefined}
        className="atlas-btn atlas-btn-quiet atlas-icon-btn"
      >
        <Paperclip size={18} aria-hidden="true" />
        {files.length > 0 && (
          <span className="atlas-count" aria-hidden="true">
            {files.length}
          </span>
        )}
      </button>
      {open && files.length > 0 && (
        <AnchoredMenu
          anchorRef={buttonRef}
          label="Files in this chat"
          onClose={() => setOpen(false)}
          data-testid="atlas-add-menu"
        >
          {canAttach && (
            <button
              type="button"
              className="atlas-menu-item"
              onClick={attachFile}
            >
              <Paperclip size={18} aria-hidden="true" />
              Attach another file
            </button>
          )}
          <ParsedFilesMenu
            onEmbedded={() => setOpen(false)}
            isLoading={isLoading}
            files={files}
            setFiles={setFiles}
            currentTokens={currentTokens}
            setCurrentTokens={setCurrentTokens}
            contextWindow={contextWindow}
            workspaceSlug={slug}
            threadSlug={threadSlug}
            canAddSources={canAddSources}
          />
        </AnchoredMenu>
      )}
    </>
  );
}
