const multer = require("multer");
const { reqBody } = require("../../utils/http");
const { validatedRequest } = require("../../utils/middleware/validatedRequest");
const { resolveWorkspaceBySlug } = require("../../utils/atlas/documents");
const {
  MeetingProblem,
  addMeeting,
  askMeetings,
  connectionsOf,
  correctMeeting,
  deleteMeeting,
  listMeetings,
  openMeeting,
  readAgain,
} = require("../../utils/atlas/meetings");
const { MAX_BYTES } = require("../../utils/atlas/meetings/parse");

function receiveFile(request, response) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BYTES, files: 1 },
  });
  return new Promise((resolve, reject) =>
    upload.single("file")(request, response, (error) =>
      error ? reject(error) : resolve(request.file)
    )
  );
}

/** The meetings of a workspace. Every route first finds the workspace that this person may open, and then sees only its meetings. */
function atlasMeetingEndpoints(app) {
  const route = (method, path, handle) =>
    app[method](
      `/atlas/workspaces/:slug/meetings${path}`,
      [validatedRequest],
      async (request, response) => {
        try {
          const { workspace, user } = await resolveWorkspaceBySlug(
            request.params.slug,
            request,
            response
          );
          if (!workspace)
            return response.status(404).json({ error: "Workspace not found." });
          const answer = await handle({ request, response, workspace, user });
          if (response.headersSent) return;
          if (!answer)
            return response
              .status(404)
              .json({ error: "This meeting is not in this workspace." });
          return response.status(200).json(answer);
        } catch (error) {
          if (error instanceof MeetingProblem)
            return response.status(400).json({ error: error.message });
          if (error.code === "LIMIT_FILE_SIZE")
            return response
              .status(400)
              .json({ error: "This transcript is larger than 10 MB." });
          console.error("[Atlas] meetings:", error.message);
          return response
            .status(error.message.includes("Invalid") ? 400 : 500)
            .json({ error: "Atlas could not do this. Try again." });
        }
      }
    );

  route("get", "", ({ workspace }) => listMeetings(workspace));

  route("post", "", async ({ request, response, workspace, user }) => {
    if (!request.is("multipart/form-data")) {
      const { text, title } = reqBody(request);
      if (typeof text !== "string" || !text.trim())
        throw new MeetingProblem("Paste the transcript first.");
      return addMeeting(workspace, { text, title }, user?.id);
    }
    const file = await receiveFile(request, response);
    if (!file) throw new MeetingProblem("Choose a transcript file.");
    // Multer reads names as latin1.
    const filename = Buffer.from(file.originalname, "latin1").toString("utf8");
    return addMeeting(workspace, { filename, buffer: file.buffer }, user?.id);
  });

  // Before "/:id", or these words would be taken for an id.
  route("get", "/connections", ({ workspace }) => connectionsOf(workspace));
  route("post", "/ask", ({ request, workspace }) => {
    const { question, ids = null } = reqBody(request);
    return askMeetings(workspace, { question, ids });
  });

  route("get", "/:id", ({ request, workspace }) =>
    openMeeting(workspace, request.params.id)
  );
  route("put", "/:id", ({ request, workspace, user }) =>
    correctMeeting(
      workspace,
      request.params.id,
      reqBody(request) ?? {},
      user?.id
    )
  );
  route("post", "/:id/read", ({ request, workspace }) =>
    readAgain(workspace, request.params.id)
  );
  route("delete", "/:id", async ({ request, response, workspace, user }) => {
    const done = await deleteMeeting(workspace, request.params.id, user);
    if (done === false)
      return response.status(403).json({
        error: "Only the person who added this meeting can delete it.",
      });
    return done && { deleted: true };
  });
}

module.exports = { atlasMeetingEndpoints };
