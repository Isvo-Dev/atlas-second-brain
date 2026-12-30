const { reqBody } = require("../../utils/http");
const { validatedRequest } = require("../../utils/middleware/validatedRequest");
const { resolveWorkspaceBySlug } = require("../../utils/atlas/documents");
const { LinkError } = require("../../utils/atlas/links/store");
const {
  addOwnLink,
  linksOfWorkspace,
  removeLink,
  undoRemoval,
} = require("../../utils/atlas/links");

/** The links between sources. Every route sees and changes only its own workspace. */
function atlasLinkEndpoints(app) {
  const route = (method, path, handle) =>
    app[method](
      `/atlas/workspaces/:slug/links${path}`,
      [validatedRequest],
      async (request, response) => {
        try {
          const { workspace } = await resolveWorkspaceBySlug(
            request.params.slug,
            request,
            response
          );
          if (!workspace)
            return response
              .status(404)
              .json({ error: "This workspace is not there." });
          const answer = await handle(workspace, request);
          return response.status(200).json(answer ?? { success: true });
        } catch (error) {
          if (error instanceof LinkError)
            return response.status(error.status).json({ error: error.message });
          console.error("[Atlas] links:", error.message);
          return response
            .status(error.message.includes("Invalid") ? 400 : 500)
            .json({ error: "Atlas could not do this. Try again." });
        }
      }
    );

  route("get", "", linksOfWorkspace);

  route("post", "", async (workspace, request) => {
    const { a, b, about, reason } = reqBody(request);
    const { id } = await addOwnLink(workspace, { a, b, about, reason });
    return { id };
  });

  // The id of a link holds a name, so it goes in the body and not in the address.
  route("post", "/remove", (workspace, request) =>
    removeLink(workspace, reqBody(request).id)
  );

  route("post", "/undo", (workspace, request) =>
    undoRemoval(workspace, reqBody(request).id)
  );
}

module.exports = { atlasLinkEndpoints };
