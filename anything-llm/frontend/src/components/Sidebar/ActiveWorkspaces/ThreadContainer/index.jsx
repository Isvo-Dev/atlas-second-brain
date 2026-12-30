import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import { Trash } from "@phosphor-icons/react";
import { useEffect, useId, useState } from "react";
import ThreadItem from "./ThreadItem";
import { useMatch, useNavigate, useParams } from "react-router-dom";
import { rememberedThread } from "@/utils/lastWorkspaceThread";
import useHoverMetaKey from "./hooks";
import { chatRows, groupByDay, limitChats } from "@/atlas/chatList.mjs";
import { isGeneralChat } from "@/atlas/chatScope.mjs";
export const THREAD_RENAME_EVENT = "renameThread";
export const THREAD_FORK_EVENT = "forkToThread";

/** The chats of one workspace, or the normal chats. */
export default function ThreadContainer({ workspace }) {
  const navigate = useNavigate();
  const listId = useId();
  const { slug, threadSlug: routeThreadSlug = null } = useParams();
  const isGeneral = isGeneralChat(workspace);
  const isInWorkspaceSettings = !!useMatch("/workspace/:slug/settings/:tab");
  const [threads, setThreads] = useState([]);
  const [hasMainChat, setHasMainChat] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const { containerRef, ctrlPressed } = useHoverMetaKey(setThreads, !loading);

  // Null is the chat without a thread, undefined is no chat of this list.
  let openSlug;
  // Workspace settings has no thread in its route, so highlight the thread
  // its back button returns to.
  if (slug === workspace.slug)
    openSlug = isInWorkspaceSettings
      ? rememberedThread(workspace.slug)
      : routeThreadSlug;

  useEffect(() => {
    const chatHandler = (event) => {
      const { threadSlug, newName } = event.detail;
      renameThread(threadSlug, newName);
    };

    window.addEventListener(THREAD_RENAME_EVENT, chatHandler);

    return () => {
      window.removeEventListener(THREAD_RENAME_EVENT, chatHandler);
    };
  }, []);

  // Refetch on every event that can add or hide a chat. Forking navigates via
  // the router, so a cancelled navigation would otherwise leave the new thread
  // missing from this list.
  useEffect(() => {
    let latest = 0;
    async function fetchThreads() {
      const request = ++latest;
      const { threads, defaultThreadChatCount } = await Workspace.threads.all(
        workspace.slug
      );
      if (request !== latest) return;
      setThreads(threads);
      setHasMainChat(defaultThreadChatCount > 0);
      setLoading(false);
    }
    fetchThreads();

    window.addEventListener(THREAD_FORK_EVENT, fetchThreads);
    return () => {
      latest = -1;
      window.removeEventListener(THREAD_FORK_EVENT, fetchThreads);
    };
  }, [workspace, openSlug]);

  function renameThread(threadSlug, name) {
    setThreads((prev) =>
      prev.map((t) => (t.slug === threadSlug ? { ...t, name } : t))
    );
  }

  const toggleForDeletion = (id) => {
    setThreads((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        return { ...t, deleted: !t.deleted };
      })
    );
  };

  // Only redirect if the open chat is being deleted. Use router navigation
  // so ActiveGenerationGuard can intercept if a response is generating.
  function leaveIfOpen(slugs) {
    if (!slugs.includes(routeThreadSlug)) return;
    navigate(isGeneral ? paths.home() : paths.workspace.chat(workspace.slug));
  }

  const handleDeleteAll = async () => {
    const slugs = threads.filter((t) => t.deleted === true).map((t) => t.slug);
    const success = await Workspace.threads.deleteBulk(workspace.slug, slugs);
    if (!success) {
      showToast("The chats could not be deleted.", "error", { clear: true });
      return;
    }
    setThreads((prev) => prev.filter((t) => !slugs.includes(t.slug)));
    leaveIfOpen(slugs);
  };

  function removeThread(thread) {
    setThreads((prev) => prev.filter((t) => t.id !== thread.id));
    leaveIfOpen([thread.slug]);
  }

  if (loading) {
    return <p className="atlas-meta atlas-side-empty">Loading chats…</p>;
  }

  const rows = chatRows(threads, {
    earlierChat: isGeneral && hasMainChat ? "Earlier chat" : null,
    mainChat:
      !isGeneral && (hasMainChat || openSlug === null) ? "Main chat" : null,
  });
  const { shown, limited } = limitChats(rows, openSlug);
  const listName = isGeneral ? "Chats" : `Chats in ${workspace.name}`;

  return (
    <div ref={containerRef} className={isGeneral ? "" : "atlas-ws-chats"}>
      {rows.length === 0 && (
        <p className="atlas-meta atlas-side-empty">No chats yet</p>
      )}
      <div role="group" aria-label={listName}>
        {groupByDay(showAll ? rows : shown).map(({ title, rows }, i) => (
          <div key={title ?? "main"} className="atlas-day">
            {title && (
              <h3 id={`${listId}-${i}`} className="atlas-day-title">
                {title}
              </h3>
            )}
            <div
              role="list"
              aria-label={title ? undefined : listName}
              aria-labelledby={title ? `${listId}-${i}` : undefined}
            >
              {rows.map((thread) => (
                <ThreadItem
                  key={thread.slug ?? "main"}
                  ctrlPressed={ctrlPressed}
                  toggleMarkForDeletion={toggleForDeletion}
                  isActive={thread.slug === openSlug}
                  workspace={workspace}
                  onRename={renameThread}
                  onRemove={removeThread}
                  thread={thread}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      {limited && (
        <button
          type="button"
          className="atlas-thread-action"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? "Show fewer" : "Show all"}
        </button>
      )}
      <DeleteAllThreadButton
        ctrlPressed={ctrlPressed}
        threads={threads}
        onDelete={handleDeleteAll}
      />
    </div>
  );
}

function DeleteAllThreadButton({ ctrlPressed, threads, onDelete }) {
  if (!ctrlPressed || threads.filter((t) => t.deleted).length === 0)
    return null;
  return (
    <button
      type="button"
      onClick={onDelete}
      className="atlas-thread-action is-danger"
    >
      <Trash weight="bold" size={14} />
      Delete selected
    </button>
  );
}
