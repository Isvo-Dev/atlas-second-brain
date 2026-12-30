import {
  Cpu,
  PaintBrush,
  FolderLock,
  ShieldCheck,
  PlugsConnected,
  Key,
} from "@phosphor-icons/react";

export const ATLAS_SETTINGS_PANELS = [
  {
    id: "models",
    label: "Models",
    shortLabel: "Models",
    href: "/settings/atlas/models",
    icon: Cpu,
  },
  {
    id: "appearance",
    label: "Appearance",
    shortLabel: "Appearance",
    href: "/settings/atlas/appearance",
    icon: PaintBrush,
  },
  {
    id: "workspaces",
    label: "Workspaces",
    shortLabel: "Workspaces",
    href: "/settings/atlas/workspaces",
    icon: FolderLock,
  },
  {
    id: "privacy",
    label: "Privacy and backup",
    shortLabel: "Privacy and backup",
    href: "/settings/atlas/privacy",
    icon: ShieldCheck,
  },
  {
    id: "connectors",
    label: "Connectors",
    shortLabel: "Connectors",
    href: "/settings/atlas/connectors",
    icon: PlugsConnected,
  },
  {
    id: "keys",
    label: "Keys and logins",
    shortLabel: "Keys and logins",
    href: "/settings/atlas/keys",
    icon: Key,
  },
];

export const ADVANCED_HREF = "/settings/atlas/advanced";
