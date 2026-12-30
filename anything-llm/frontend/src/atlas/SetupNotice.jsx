import React, { useEffect, useState } from "react";
import { Warning } from "@phosphor-icons/react";
import AtlasAPI from "./api";
import { ATLAS_MODEL_CHANGED_EVENT } from "./events";
import "./banner.css";

// Hidden until Atlas is opened again.
let dismissed = "";

/** Says when Atlas runs with another model or embedder than it was set up with. */
export default function SetupNotice() {
  const [problems, setProblems] = useState([]);

  useEffect(() => {
    let mounted = true;
    const check = () =>
      AtlasAPI.getSetupCheck()
        .then(({ problems }) => mounted && setProblems(problems ?? []))
        .catch(() => {});
    check();
    window.addEventListener(ATLAS_MODEL_CHANGED_EVENT, check);
    return () => {
      mounted = false;
      window.removeEventListener(ATLAS_MODEL_CHANGED_EVENT, check);
    };
  }, []);

  const key = problems.map(({ text }) => text).join("\n");
  if (!key || key === dismissed) return null;

  return (
    <div
      className="atlas-notice atlas-banner-notice"
      role="alert"
      data-testid="atlas-setup-notice"
    >
      <Warning size={16} aria-hidden="true" />
      <div>
        {problems.map(({ id, text }) => (
          <p key={id} style={{ margin: 0 }}>
            {text}
          </p>
        ))}
      </div>
      <button
        type="button"
        className="atlas-btn"
        onClick={() => {
          dismissed = key;
          setProblems([]);
        }}
        data-testid="atlas-setup-notice-dismiss"
      >
        Dismiss
      </button>
    </div>
  );
}
