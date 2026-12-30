import { Link } from "react-router-dom";
import { isMobile } from "react-device-detect";
import { CaretRight } from "@phosphor-icons/react";
import SettingsSidebar from "@/components/SettingsSidebar";
import { useCanViewChatHistory } from "@/components/CanViewChatHistory";
import useUser from "@/hooks/useUser";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import { useAtlas } from "../AtlasContext";
import { visibleGroups } from "./advancedLinks.mjs";
import "../settings.css";

export default function AdvancedSettings() {
  const { user } = useUser();
  const { viewable } = useCanViewChatHistory();
  const { voiceOffered } = useAtlas();
  const groups = visibleGroups({
    user,
    voiceOffered,
    can: (viewer, permission) => userCan(viewer, PERMISSIONS[permission]),
    canViewChats: viewable,
  });

  return (
    <div className="w-screen h-screen overflow-hidden bg-zinc-950 light:bg-slate-50 flex">
      <SettingsSidebar />
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="atlas-settings-surface relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[10px] border border-theme-sidebar-border bg-theme-bg-primary w-full h-full overflow-hidden flex flex-col"
      >
        <main className="atlas-settings-shell">
          <div className="atlas-settings-container">
            <div className="atlas-settings-header">
              <div>
                <h1
                  className="atlas-settings-title"
                  data-testid="atlas-advanced-title"
                >
                  Advanced
                </h1>
                <p className="atlas-help">
                  Technical pages. Atlas works without changing anything here.
                </p>
              </div>
            </div>

            {groups.length === 0 && (
              <p className="atlas-empty">
                There is nothing here for you to change. Ask the person who
                manages Atlas.
              </p>
            )}
            {groups.map((group) => (
              <section
                key={group.id}
                className="atlas-card"
                aria-labelledby={`atlas-advanced-${group.id}`}
                data-testid={`atlas-advanced-group-${group.id}`}
              >
                <h2
                  id={`atlas-advanced-${group.id}`}
                  className="atlas-card-title"
                >
                  {group.title}
                </h2>
                <ul className="atlas-set-links">
                  {group.links.map((link) => (
                    <li key={link.href}>
                      <Link to={link.href} className="atlas-set-link">
                        <span className="atlas-set-break">
                          <span className="atlas-set-row-title">
                            {link.label}
                          </span>
                          <span className="atlas-meta">{link.text}</span>
                        </span>
                        <CaretRight size={14} aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </main>
      </div>
    </div>
  );
}
