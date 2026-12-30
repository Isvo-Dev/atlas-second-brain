import React, { useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import useLogo from "@/hooks/useLogo";

import AtlasMark from "./AtlasMark";
import { useAtlas } from "./AtlasContext";
import System from "@/models/system";
import Workspace from "@/models/workspace";
import { workspaceModelInfo } from "./answerRule.mjs";
import { ATLAS_MODEL_CHANGED_EVENT } from "./events";

export default function AtlasLogo({ compact = false, visible = true }) {
  const { appearance } = useAtlas();
  const { logo, isCustomLogo } = useLogo();

  if (isCustomLogo && logo) {
    return (
      <img
        src={logo}
        alt="Atlas"
        className={`rounded max-h-[24px] object-contain transition-opacity duration-300 ${visible ? "opacity-100" : "opacity-0"}`}
      />
    );
  }

  return (
    <span
      className={`atlas-logo-root inline-flex items-center gap-2 select-none transition-opacity duration-200 ${visible ? "opacity-100" : "opacity-0"}`}
      style={{ lineHeight: 1 }}
      data-testid="atlas-logo"
    >
      <AtlasMark theme={appearance} size={28} />
      {!compact && (
        <span className="inline-flex items-baseline gap-1.5">
          <span className="atlas-logo-wordmark">Atlas</span>
          <ModelPlace />
        </span>
      )}
    </span>
  );
}

/** Says where the model of this page answers. When Atlas cannot tell, it says nothing. */
function ModelPlace() {
  const { slug } = useParams();
  const { pathname } = useLocation();
  const [cloud, setCloud] = useState(null);

  useEffect(() => {
    let last = 0;
    const read = async () => {
      const turn = ++last;
      const [system, workspace] = await Promise.all([
        System.keys().catch(() => null),
        slug ? Workspace.bySlug(slug).catch(() => null) : null,
      ]);
      if (turn !== last) return;
      // Without the workspace, its own model is not known either.
      const known = system && (!slug || workspace);
      const setup = { llmProvider: system?.LLMProvider };
      setCloud(
        known ? workspaceModelInfo(setup, system, workspace).cloud : null
      );
    };
    read();
    window.addEventListener(ATLAS_MODEL_CHANGED_EVENT, read);
    return () => {
      last = -1;
      window.removeEventListener(ATLAS_MODEL_CHANGED_EVENT, read);
    };
  }, [slug, pathname]);

  if (cloud === null) return null;
  return (
    <span className="atlas-logo-pill" data-testid="atlas-logo-place">
      {cloud ? "ONLINE" : "LOCAL"}
    </span>
  );
}
