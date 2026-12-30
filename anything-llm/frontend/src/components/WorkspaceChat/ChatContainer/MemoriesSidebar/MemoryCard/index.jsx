import moment from "moment";
import { useRef, useState } from "react";
import { DotsThreeVertical, Pencil, Trash } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { memoryState } from "@/atlas/memoryState.mjs";
import AnchoredMenu from "../../AnchoredMenu";
import { useMemoriesContext } from "../MemoriesContext";

export default function MemoryCard({ memory }) {
  const { t } = useTranslation();
  const { handleDelete, openEditModal } = useMemoriesContext();
  const [menuOpen, setMenuOpen] = useState(false);
  const buttonRef = useRef(null);
  const { active, reason, canEdit } = memoryState(memory);

  return (
    <div
      className="relative shrink-0 bg-zinc-900 light:bg-white light:border light:border-slate-300 rounded-lg p-3 flex gap-0.5 items-start"
      data-testid={active ? "memory-card" : "memory-card-inactive"}
    >
      <div className="flex-1 min-w-0">
        {!active && <span className="atlas-badge">Not used</span>}
        <p
          className={`text-sm leading-5 [overflow-wrap:anywhere] ${active ? "text-zinc-50 light:text-slate-900" : "mt-1.5 text-zinc-400 light:text-slate-600"}`}
        >
          {memory.content}
        </p>
        {reason && <p className="atlas-meta mt-1.5">{reason}</p>}
        <p className="atlas-meta mt-1.5">
          {moment(memory.createdAt).format("ll")}
        </p>
      </div>
      {canEdit ? (
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setMenuOpen(!menuOpen)}
          aria-label="Change this memory"
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          className="atlas-btn atlas-btn-quiet atlas-icon-btn"
        >
          <DotsThreeVertical size={18} weight="bold" aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => handleDelete(memory.id)}
          className="atlas-btn"
        >
          {t("chat_window.memories.menu.delete")}
        </button>
      )}
      {menuOpen && (
        <AnchoredMenu
          anchorRef={buttonRef}
          label="Change this memory"
          onClose={() => setMenuOpen(false)}
        >
          <button
            type="button"
            className="atlas-menu-item"
            onClick={() => {
              setMenuOpen(false);
              openEditModal(memory);
            }}
          >
            <Pencil size={18} aria-hidden="true" />
            {t("chat_window.memories.menu.edit")}
          </button>
          <button
            type="button"
            className="atlas-menu-item"
            onClick={() => {
              setMenuOpen(false);
              handleDelete(memory.id);
            }}
          >
            <Trash size={18} aria-hidden="true" />
            {t("chat_window.memories.menu.delete")}
          </button>
        </AnchoredMenu>
      )}
    </div>
  );
}
