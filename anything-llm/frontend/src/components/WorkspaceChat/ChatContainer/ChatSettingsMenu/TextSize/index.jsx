import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

const SIZES = ["small", "normal", "large"];

export default function TextSizeRow() {
  const { t } = useTranslation();
  const id = useId();
  const [selected, setSelected] = useState(
    window.localStorage.getItem("anythingllm_text_size") || "normal"
  );

  function choose(size) {
    setSelected(size);
    window.localStorage.setItem("anythingllm_text_size", size);
    window.dispatchEvent(new CustomEvent("textSizeChange", { detail: size }));
  }

  return (
    <div className="atlas-menu-row" role="group" aria-labelledby={id}>
      <span id={id}>{t("chat_window.text_size_label")}</span>
      <span className="atlas-segmented">
        {SIZES.map((size) => (
          <button
            key={size}
            type="button"
            aria-pressed={selected === size}
            className={`atlas-segmented-btn ${selected === size ? "is-active" : ""}`}
            onClick={() => choose(size)}
          >
            {t(`chat_window.${size}`)}
          </button>
        ))}
      </span>
    </div>
  );
}
