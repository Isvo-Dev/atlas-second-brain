const { reqBody, multiUserMode, userFromSession } = require("../../utils/http");
const {
  PERMISSIONS,
  flexPermissionValid,
} = require("../../utils/middleware/multiUserProtected");
const { validatedRequest } = require("../../utils/middleware/validatedRequest");
const { resolveWorkspaceBySlug } = require("../../utils/atlas/documents");
const {
  NO_SOURCES_HERE,
  holdsNormalChats,
} = require("../../utils/atlas/normalChats");
const {
  FollowProblem,
  askForPiece,
  countNew,
  listFollows,
  lookAt,
  markSeen,
  previewFollow,
  setFollow,
  startFollow,
  stopFollow,
  undoStop,
} = require("../../utils/atlas/follow");

const FAILED = "Atlas could not do this. Try again.";

/** Following channels, podcasts and newsletters. A person sees and changes only the follows of their own workspaces. */
function atlasFollowEndpoints(app) {
  const mayAdd = [
    validatedRequest,
    flexPermissionValid(PERMISSIONS.documentsManage),
  ];

  const answering = (handle) => async (request, response) => {
    try {
      const answer = await handle(request, response);
      if (!response.headersSent) response.status(200).json(answer);
    } catch (error) {
      if (error instanceof FollowProblem)
        return response.status(422).json({ error: error.message });
      console.error("[Atlas] following:", error.message);
      return response
        .status(error.message.includes("Invalid") ? 400 : 500)
        .json({ error: FAILED });
    }
  };

  /** The workspaces of this person, without the place of the normal chats. */
  async function ownWorkspaces(request, response) {
    const { Workspace } = require("../../models/workspace");
    const all = multiUserMode(response)
      ? await Workspace.whereWithUser(await userFromSession(request, response))
      : await Workspace.where();
    return all.filter((workspace) => !holdsNormalChats(workspace));
  }

  app.get(
    "/atlas/following",
    [validatedRequest],
    answering(async (request, response) => {
      const lists = await Promise.all(
        (await ownWorkspaces(request, response)).map(listFollows)
      );
      return {
        follows: lists
          .flatMap(({ follows }) => follows)
          .sort((a, b) => b.followedAt.localeCompare(a.followedAt)),
        notices: lists.map(({ notice }) => notice).filter(Boolean),
      };
    })
  );

  app.get(
    "/atlas/following/new",
    [validatedRequest],
    answering(async (request, response) => ({
      count: (await ownWorkspaces(request, response))
        .map(countNew)
        .reduce((sum, count) => sum + count, 0),
    }))
  );

  app.post(
    "/atlas/following/preview",
    mayAdd,
    answering((request) => previewFollow(reqBody(request).address))
  );

  /** `handle` returns false when this workspace has no such follow. */
  const route = (method, path, handle, guards = mayAdd) =>
    app[method](
      `/atlas/workspaces/:slug/following${path}`,
      guards,
      answering(async (request, response) => {
        const { workspace, user } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace)
          return response.status(404).json({ error: "Workspace not found." });
        const done = await handle({ request, workspace, user });
        if (done === false)
          return response
            .status(404)
            .json({ error: "This workspace does not follow this any more." });
        return { success: true };
      })
    );

  route("post", "", async ({ request, workspace, user }) => {
    if (holdsNormalChats(workspace))
      throw new FollowProblem("no-place", NO_SOURCES_HERE);
    const { address, auto, latest } = reqBody(request);
    await startFollow(workspace, user?.id, {
      address: String(address ?? ""),
      auto: auto !== false,
      latest: latest === true,
    });
  });

  route("put", "/:id", ({ request, workspace }) => {
    const { paused, auto } = reqBody(request);
    return setFollow(workspace, request.params.id, { paused, auto });
  });

  route("delete", "/:id", ({ request, workspace }) =>
    stopFollow(workspace, request.params.id)
  );

  route("post", "/:id/undo", ({ request, workspace }) =>
    undoStop(workspace, request.params.id)
  );

  route("post", "/:id/look", async ({ request, workspace }) => {
    const { follows } = await listFollows(workspace);
    if (!follows.some(({ id }) => id === request.params.id)) return false;
    await lookAt(workspace, request.params.id);
  });

  route("post", "/:id/pieces/:key", ({ request, workspace }) =>
    askForPiece(workspace, request.params.id, request.params.key)
  );

  // Reading the list is enough to say that a piece is known.
  route(
    "post",
    "/:id/seen",
    ({ request, workspace }) =>
      markSeen(workspace, request.params.id, reqBody(request).key),
    [validatedRequest]
  );
}

module.exports = { atlasFollowEndpoints };
