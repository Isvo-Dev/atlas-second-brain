import useUser from "@/hooks/useUser";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import paths from "@/utils/paths";
import { ArrowUUpLeft, Wrench } from "@phosphor-icons/react";
import { Link, useMatch, useNavigate } from "react-router-dom";
import { chatReturnPath } from "@/utils/lastWorkspaceThread";
import { useAtlas } from "@/atlas/AtlasContext";

/**
 * The settings page the settings button opens: the first one the user may
 * see. Null when the user may see none, so there is nothing to open.
 * @param {object|null} user - Null in single-user mode.
 * @returns {string|null}
 */
export function settingsEntryPath(user) {
  const pages = [
    [PERMISSIONS.customizationManage, paths.settings.interface],
    [PERMISSIONS.usersManage, paths.settings.users],
    [PERMISSIONS.invitesManage, paths.settings.invites],
    [PERMISSIONS.workspacesViewAll, paths.settings.workspaces],
    [PERMISSIONS.chatsViewAll, paths.settings.chats],
    [PERMISSIONS.aiProvidersManage, paths.settings.llmPreference],
    [PERMISSIONS.agentSkillsManage, paths.settings.agentSkills],
    [PERMISSIONS.defaultSystemPromptManage, paths.settings.defaultSystemPrompt],
    [PERMISSIONS.promptVariablesManage, paths.settings.systemPromptVariables],
    [PERMISSIONS.eventLogsManage, paths.settings.logs],
    [PERMISSIONS.apiKeysManage, paths.settings.apiKeys],
  ];
  const page = pages.find(([permission]) => userCan(user, permission));
  return page ? page[1]() : null;
}

export default function SettingsButton() {
  const isInSettings = !!useMatch("/settings/*");
  const navigate = useNavigate();
  const { user } = useUser();
  const { simplifiedSettings } = useAtlas();

  const rawSettingsPath = settingsEntryPath(user);
  if (!rawSettingsPath) return null;
  const settingsPath = simplifiedSettings
    ? paths.settings.atlas("models")
    : rawSettingsPath;

  if (isInSettings)
    return (
      <Link
        to={paths.home()}
        onClick={async (e) => {
          e.preventDefault();
          navigate(await chatReturnPath());
        }}
        className="atlas-footer-item"
        aria-label="Home"
        data-tooltip-id="footer-item"
        data-tooltip-content="Back to your chats"
      >
        <ArrowUUpLeft size={20} weight="fill" />
        <span>Home</span>
      </Link>
    );

  return (
    <Link
      to={settingsPath}
      className="atlas-footer-item"
      aria-label="Settings"
      data-tooltip-id="footer-item"
      data-tooltip-content="Open settings"
    >
      <Wrench size={20} weight="fill" />
      <span>Settings</span>
    </Link>
  );
}
