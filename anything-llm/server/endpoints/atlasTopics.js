const { reqBody } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const { resolveWorkspaceBySlug } = require("../utils/atlas/documents");
const {
  changeTopics,
  queueTopics,
  topicsOfFile,
} = require("../utils/atlas/topics");

/** The topics of one source. Every route sees only the sources of its own workspace. */
function atlasTopicEndpoints(app) {
  const route = (method, path, handle) =>
    app[method](
      `/atlas/workspaces/:slug/topics/:filename${path}`,
      [validatedRequest],
      async (request, response) => {
        try {
          const { workspace } = await resolveWorkspaceBySlug(
            request.params.slug,
            request,
            response
          );
          const answer =
            workspace &&
            (await handle(workspace, request.params.filename, request));
          if (!answer)
            return response
              .status(404)
              .json({ error: "This source is not in this workspace." });
          const { sourceId: _, ...shown } = answer;
          return response.status(200).json(shown);
        } catch (error) {
          console.error("[Atlas] topics:", error.message);
          return response
            .status(error.message.includes("Invalid") ? 400 : 500)
            .json({ error: "Atlas could not do this. Try again." });
        }
      }
    );

  route("get", "", topicsOfFile);

  // One topic that is added or removed, never a whole list: the list on a screen can be older than the one that is saved.
  route("put", "", (workspace, filename, request) => {
    const { add, remove } = reqBody(request);
    return changeTopics(workspace, filename, { add, remove });
  });

  route("post", "/suggest", async (workspace, filename) => {
    const source = await topicsOfFile(workspace, filename);
    if (!source?.canSuggest || ["person", "reading"].includes(source.state))
      return source;
    queueTopics(workspace, source.sourceId);
    return topicsOfFile(workspace, filename);
  });
}

module.exports = { atlasTopicEndpoints };
