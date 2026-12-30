import useScrollActiveItemIntoView from "@/hooks/useScrollActiveItemIntoView";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import { chatName } from "@/atlas/chatList.mjs";
import {
  ArrowCounterClockwise,
  PencilSimple,
  Trash,
  X,
} from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import RowMenu from "../../../RowMenu";

export default function ThreadItem({
  isActive,
  workspace,
  thread,
  onRename,
  onRemove,
  toggleMarkForDeletion,
  ctrlPressed = false,
}) {
  const name = chatName(thread.name);
  const { ref } = useScrollActiveItemIntoView({
    isActive,
    behavior: "instant",
    block: "nearest",
  });

  if (thread.deleted)
    return (
      <div role="listitem" className="atlas-thread-row">
        <p className="atlas-thread-link italic">Deleted chat</p>
        {ctrlPressed && (
          <button
            type="button"
            className="atlas-row-btn"
            aria-label={`Keep ${name}`}
            onClick={() => toggleMarkForDeletion(thread.id)}
          >
            <ArrowCounterClockwise size={18} />
          </button>
        )}
      </div>
    );

  return (
    <div
      role="listitem"
      className={`atlas-thread-row ${isActive ? "is-active" : ""}`}
    >
      <Link
        ref={ref}
        to={
          thread.slug
            ? paths.workspace.thread(workspace.slug, thread.slug)
            : paths.workspace.chat(workspace.slug)
        }
        data-tooltip-id="workspace-thread-name"
        data-tooltip-content={name}
        className="atlas-thread-link"
        aria-current={isActive ? "page" : undefined}
      >
        {name}
      </Link>
      {!!thread.slug &&
        (ctrlPressed ? (
          <button
            type="button"
            className="atlas-row-btn"
            aria-label={`Select ${name} to delete`}
            onClick={() => toggleMarkForDeletion(thread.id)}
          >
            <X weight="bold" size={18} />
          </button>
        ) : (
          <ThreadMenu
            workspace={workspace}
            thread={thread}
            name={name}
            onRename={onRename}
            onRemove={onRemove}
          />
        ))}
    </div>
  );
}

function ThreadMenu({ workspace, thread, name, onRename, onRemove }) {
  const renameThread = async () => {
    const newName = window
      .prompt("What would you like to rename this chat to?", name)
      ?.trim();
    if (!newName || newName === name) return;

    const { message } = await Workspace.threads.update(
      workspace.slug,
      thread.slug,
      { name: newName }
    );
    if (!!message) {
      showToast(`The chat could not be renamed. ${message}`, "error", {
        clear: true,
      });
      return;
    }
    onRename(thread.slug, newName);
  };

  const handleDelete = async () => {
    if (
      !window.confirm(
        "Are you sure you want to delete this chat? All of its messages will be deleted. You cannot undo this."
      )
    )
      return;
    const success = await Workspace.threads.delete(workspace.slug, thread.slug);
    if (!success) {
      showToast("The chat could not be deleted.", "error", { clear: true });
      return;
    }
    showToast("Chat deleted.", "success", { clear: true });
    onRemove(thread);
  };

  return (
    <RowMenu
      label={`Options for ${name}`}
      items={[
        { label: "Rename", icon: PencilSimple, onSelect: renameThread },
        { label: "Delete chat", icon: Trash, onSelect: handleDelete },
      ]}
    />
  );
}
