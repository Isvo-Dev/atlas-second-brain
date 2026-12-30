import { useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { saveAs } from "file-saver";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import moment from "moment";

const EXPORT_FORMATS = [
  { key: "pdf", label: "PDF", ext: "pdf" },
  { key: "markdown", label: "Markdown", ext: "md" },
  { key: "plaintext", label: "Plain text", ext: "txt" },
  { key: "json", label: "JSON", ext: "json" },
  { key: "html", label: "HTML", ext: "html" },
];

export default function ExportRow({
  history = [],
  workspace = null,
  threadSlug = null,
  onClose,
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  async function handleExport(format) {
    if (exporting || !workspace?.slug) return;
    setExporting(true);
    const blob = await Workspace.exportChatsToType(
      workspace.slug,
      threadSlug,
      format.key
    );
    if (blob) {
      const stamp = moment().format("YYYY-MM-DD HH:mm:ss");
      saveAs(blob, `Atlas chat - ${stamp}.${format.ext}`);
    } else {
      showToast("The chat could not be exported. Try again.", "error");
    }
    setExporting(false);
    onClose();
  }

  if (history.length === 0) return null;
  return (
    <>
      <button
        type="button"
        className="atlas-menu-item"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {exporting ? t("chat_window.exporting") : t("chat_window.export")}
        <CaretDown className="atlas-menu-caret" size={14} aria-hidden="true" />
      </button>
      {open && (
        <div
          className="atlas-menu-formats"
          role="group"
          aria-label={t("chat_window.export")}
        >
          {EXPORT_FORMATS.map((format) => (
            <button
              key={format.key}
              type="button"
              className="atlas-menu-item"
              disabled={exporting}
              onClick={() => handleExport(format)}
            >
              {format.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
