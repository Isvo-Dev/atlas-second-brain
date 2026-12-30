import paths from "@/utils/paths";
import { requestAddSource } from "@/atlas/events";

const CHECK_EVERY = 100;
const GIVE_UP_AFTER = 10_000;

// The banner does the adding. This part of it is there in every view.
const banner = () =>
  document.querySelector('[data-testid="atlas-add-source-input"]');

/**
 * Opens a workspace and then "Add source" in it. Each workspace has a banner
 * of its own and the one before stays until the new one is loaded, so this
 * waits for a new banner. It outlives the sidebar, which goes with the page.
 */
export default function addSourceAfterOpening(workspaceSlug, navigate) {
  const path = paths.workspace.chat(workspaceSlug);
  const bannerBefore = banner();
  const startedAt = Date.now();
  navigate(path);

  const timer = setInterval(() => {
    if (Date.now() - startedAt > GIVE_UP_AFTER) return clearInterval(timer);
    const current = banner();
    if (!current || current === bannerBefore) return;
    if (window.location.pathname !== path) return;
    clearInterval(timer);
    // One step later the new banner listens.
    setTimeout(requestAddSource, CHECK_EVERY);
  }, CHECK_EVERY);
}
