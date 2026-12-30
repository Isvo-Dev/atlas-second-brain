import { Plus, X } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { shownWorkspaceName } from "@/atlas/chatScope.mjs";
import ChatSidebar from "../ChatSidebar";
import {
  MEMORY_LIMIT,
  MemoriesProvider,
  useMemoriesContext,
} from "./MemoriesContext";
import PersonalizationToggle from "./PersonalizationToggle";
import MemoryCard from "./MemoryCard";
import MemoryModal from "./MemoryModal";

export { useMemoriesSidebar } from "../ChatSidebar";

export default function MemoriesSidebar({ workspace }) {
  return (
    <MemoriesProvider workspace={workspace}>
      <MemoriesSidebarContent />
    </MemoriesProvider>
  );
}

function MemoriesSidebarContent() {
  const { sidebarOpen, canToggle, enabled } = useMemoriesContext();

  if (!canToggle && !enabled) return null;
  return (
    <>
      <ChatSidebar isOpen={sidebarOpen}>
        <SidebarPanel>
          <SidebarHeader />
          <PersonalizationToggle />
          <MemoryList />
        </SidebarPanel>
      </ChatSidebar>
      <MemoryModalWrapper />
    </>
  );
}

function SidebarPanel({ children }) {
  return (
    <div className="atlas-memories w-[366px] flex-shrink-0 flex flex-col gap-5 overflow-y-auto no-scroll">
      {children}
    </div>
  );
}

function MemoryList() {
  const { t } = useTranslation();
  const { enabled, memories } = useMemoriesContext();

  if (!enabled) return null;
  return (
    <>
      <WorkspaceHeading />
      {memories.workspace.length > 0 ? (
        <MemoryCards memories={memories.workspace} />
      ) : (
        <EmptyState />
      )}
      {memories.global.length > 0 && (
        <>
          <h3 className="atlas-field-label">
            {t("chat_window.memories.tab_global")}
          </h3>
          <MemoryCards memories={memories.global} />
        </>
      )}
    </>
  );
}

function MemoryCards({ memories }) {
  return (
    <div className="flex flex-col gap-1.5 pb-4">
      {memories.map((memory) => (
        <MemoryCard key={memory.id} memory={memory} />
      ))}
    </div>
  );
}

function WorkspaceHeading() {
  const { t } = useTranslation();
  const { workspace, memories, openCreateModal } = useMemoriesContext();
  const count = memories.workspace.length;
  const name =
    shownWorkspaceName(workspace) || t("chat_window.memories.tab_workspace");

  return (
    <div className="flex items-center justify-between shrink-0 gap-2">
      <h3 className="atlas-field-label [overflow-wrap:anywhere]">
        {name} ({count}/{MEMORY_LIMIT})
      </h3>
      <button
        type="button"
        onClick={openCreateModal}
        disabled={count >= MEMORY_LIMIT}
        aria-label={t("chat_window.memories.modal.create_title")}
        title={t("chat_window.memories.modal.create_title")}
        className="atlas-btn atlas-btn-quiet atlas-icon-btn"
      >
        <Plus size={18} aria-hidden="true" />
      </button>
    </div>
  );
}

function MemoryModalWrapper() {
  const {
    enabled,
    modalState,
    editingMemory,
    closeModal,
    handleCreate,
    handleUpdate,
  } = useMemoriesContext();

  if (!enabled) return null;
  return (
    <MemoryModal
      isOpen={modalState.open}
      mode={modalState.mode}
      initialContent={editingMemory?.content || ""}
      onClose={closeModal}
      onSubmit={(content) => {
        if (modalState.mode === "edit" && editingMemory) {
          handleUpdate(editingMemory.id, content);
        } else {
          handleCreate(content);
        }
      }}
    />
  );
}

function SidebarHeader() {
  const { t } = useTranslation();
  const { closeSidebar } = useMemoriesContext();

  return (
    <div className="flex items-start justify-between shrink-0">
      <p className="font-medium text-base leading-6 text-zinc-50 light:text-slate-900">
        {t("chat_window.memories.title")}
      </p>
      <button
        onClick={closeSidebar}
        type="button"
        aria-label="Close memories"
        className="atlas-btn atlas-btn-quiet atlas-icon-btn"
      >
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}

function EmptyState() {
  const { t } = useTranslation();
  const { openCreateModal } = useMemoriesContext();
  return (
    <p className="text-sm leading-5 text-zinc-400 light:text-slate-600 text-center">
      {t("chat_window.memories.empty")}{" "}
      <button
        type="button"
        onClick={openCreateModal}
        className="text-zinc-50 light:text-slate-900 underline border-none bg-transparent cursor-pointer p-0 text-sm leading-5 font-normal"
      >
        {t("chat_window.memories.empty_cta")}
      </button>
    </p>
  );
}
