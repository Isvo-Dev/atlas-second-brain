/** `id` is the last part of the address, `path` the name in paths.workspace.settings. */
const TABS = [
  { id: "general-appearance", path: "generalAppearance", label: "General" },
  { id: "chat-settings", path: "chatSettings", label: "Answers" },
  { id: "vector-database", path: "vectorDatabase", label: "Search" },
  { id: "agent-config", path: "agentConfig", label: "Skills" },
  { id: "members", path: "members", label: "Members" },
];

/** Members has its own permission and only exists when Atlas has several users. */
export function visibleTabs({ canManage, canManageMembers }) {
  return TABS.filter((tab) =>
    tab.id === "members" ? canManageMembers : canManage
  );
}

/** The tab for this address, else the first one, or null when there is none. */
export function tabToShow(id, access) {
  const tabs = visibleTabs(access);
  return (tabs.find((tab) => tab.id === id) ?? tabs[0])?.id ?? null;
}
