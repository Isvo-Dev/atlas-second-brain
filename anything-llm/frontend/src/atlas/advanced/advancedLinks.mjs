/**
 * The technical pages behind Settings > Advanced.
 *
 * `permission` is a key of PERMISSIONS. `only` limits a page to an Atlas with
 * one person ("single") or with several users ("multi"). `admin` pages are for
 * admins, and `chats` pages open only when the server shows saved chats.
 * `withoutVoice` replaces the words while the setting features.voice is off.
 */
export const ADVANCED_GROUPS = [
  {
    id: "models",
    title: "Models and search",
    links: [
      {
        href: "/settings/llm-preference",
        label: "Model provider",
        text: "The service or program that writes the answers.",
        permission: "aiProvidersManage",
      },
      {
        href: "/settings/model-routers",
        label: "Model rules",
        text: "Send some questions to another model.",
        permission: "aiProvidersManage",
      },
      {
        href: "/settings/embedding-preference",
        label: "Search model",
        text: "Finds the right passages in your sources.",
        permission: "aiProvidersManage",
      },
      {
        href: "/settings/text-splitter-preference",
        label: "Passage length",
        text: "How Atlas cuts your sources into passages.",
        permission: "aiProvidersManage",
      },
      {
        href: "/settings/vector-database",
        label: "Search storage",
        text: "Where the searchable text is kept.",
        permission: "aiProvidersManage",
      },
      {
        href: "/settings/image-generation-preference",
        label: "Image model",
        text: "Makes pictures when you ask for one.",
        permission: "aiProvidersManage",
      },
      {
        href: "/settings/audio-preference",
        label: "Voice",
        text: "Speak your questions and hear the answers.",
        permission: "aiProvidersManage",
        withoutVoice: {
          label: "Dictation and reading aloud",
          text: "How Atlas writes down what you say and reads an answer aloud.",
        },
      },
      {
        href: "/settings/transcription-preference",
        label: "Speech to text",
        text: "Turns recordings and videos into text.",
        permission: "aiProvidersManage",
      },
    ],
  },
  {
    id: "agent",
    title: "Agent and automation",
    links: [
      {
        href: "/settings/agents",
        label: "Agent skills",
        text: "What the agent can do, and the tools it may use.",
        permission: "agentSkillsManage",
      },
      {
        href: "/settings/scheduled-jobs",
        label: "Scheduled jobs",
        text: "Tasks that Atlas runs at a set time.",
        only: "single",
      },
      {
        href: "/settings/default-system-prompt",
        label: "Standard instructions",
        text: "The instructions every new workspace starts with.",
        permission: "defaultSystemPromptManage",
      },
      {
        href: "/settings/system-prompt-variables",
        label: "Words to fill in",
        text: "Short codes in instructions, such as today's date.",
        permission: "promptVariablesManage",
      },
    ],
  },
  {
    id: "security",
    title: "Security and logs",
    links: [
      {
        href: "/settings/security",
        label: "Password and users",
        text: "Protect Atlas with a password or let more people in.",
        only: "single",
      },
      {
        href: "/settings/users",
        label: "Users",
        text: "The people who can sign in.",
        permission: "usersManage",
        only: "multi",
      },
      {
        href: "/settings/roles",
        label: "Roles",
        text: "What each kind of user may do.",
        only: "multi",
        admin: true,
      },
      {
        href: "/settings/invites",
        label: "Invites",
        text: "Links that let someone join.",
        permission: "invitesManage",
        only: "multi",
      },
      {
        href: "/settings/workspaces",
        label: "All workspaces",
        text: "Every workspace and who can use it.",
        permission: "workspacesViewAll",
        only: "multi",
      },
      {
        href: "/settings/privacy",
        label: "Where your data goes",
        text: "The services that get your text.",
        admin: true,
      },
      {
        href: "/settings/api-keys",
        label: "Access keys",
        text: "Let other apps use Atlas.",
        permission: "apiKeysManage",
      },
      {
        href: "/settings/workspace-chats",
        label: "Saved chats",
        text: "Read, export or delete the chats of all workspaces.",
        permission: "chatsViewAll",
        chats: true,
      },
      {
        href: "/settings/event-logs",
        label: "Event log",
        text: "What happened in Atlas, and when.",
        permission: "eventLogsManage",
      },
    ],
  },
];

/** Pages of upstream services that Atlas does not use. They lead to Settings. */
export const RETIRED_ADDRESSES = [
  "/settings/community-hub/trending",
  "/settings/community-hub/authentication",
  "/settings/community-hub/import-item",
  "/settings/mobile-connections",
  "/settings/embed-chat-widgets",
  "/settings/browser-extension",
  "/settings/beta-features",
  "/settings/beta-features/live-document-sync/manage",
  "/settings/external-connections/telegram",
];

function isVisible(link, { user, can, canViewChats }) {
  if (link.only && link.only !== (user ? "multi" : "single")) return false;
  if (link.chats && !canViewChats) return false;
  if (!user) return true;
  if (link.admin && user.role !== "admin") return false;
  return !link.permission || can(user, link.permission);
}

/** The groups with the pages this person may open, without empty groups. */
export function visibleGroups(viewer) {
  return ADVANCED_GROUPS.map((group) => ({
    ...group,
    links: group.links
      .filter((link) => isVisible(link, viewer))
      .map((link) =>
        viewer.voiceOffered ? link : { ...link, ...link.withoutVoice }
      ),
  })).filter((group) => group.links.length > 0);
}
