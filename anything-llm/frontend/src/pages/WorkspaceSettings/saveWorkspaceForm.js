import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import { castToType } from "@/utils/types";

/**
 * Saves every named field of a settings form. Resolves false when it was not
 * saved, which keeps the fields marked as changed so the next save retries them.
 */
export async function saveWorkspaceForm(slug, formEl) {
  const data = {};
  for (const [key, value] of new FormData(formEl).entries())
    data[key] = castToType(key, value);

  const { workspace, message } = await Workspace.update(slug, data);
  if (!workspace)
    showToast(
      `This was not saved. ${message || "Try again in a moment."}`,
      "error",
      { clear: true }
    );
  return !!workspace;
}
