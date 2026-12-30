const fs = require("fs");
const multer = require("multer");
const { reqBody } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const { resolveWorkspaceBySlug } = require("../utils/atlas/documents");
const {
  MAX_BYTES,
  addPodcastJob,
  clearLeftovers,
  listPodcastJobs,
  newJobFolder,
  pickEpisode,
  removePodcastJob,
  startPodcastJob,
} = require("../utils/atlas/podcastJobs");

/** Puts the uploaded sound straight into the folder of its job, not into memory. */
function receiveFile(request, response, place) {
  const storage = multer.diskStorage({
    destination: place.folder,
    filename: (_request, _file, done) => done(null, "sound"),
  });
  const upload = multer({ storage, limits: { fileSize: MAX_BYTES } });
  return new Promise((resolve, reject) =>
    upload.single("file")(request, response, (error) =>
      error ? reject(error) : resolve(request.file)
    )
  );
}

/** The podcast episodes that are being added to a workspace. Every route sees only the jobs of its own workspace. */
function atlasPodcastEndpoints(app) {
  clearLeftovers();

  const route = (method, path, handle) =>
    app[method](
      `/atlas/workspaces/:slug/podcasts${path}`,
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
              .json({ error: "This episode is not being added here." });
          return response.status(200).json(answer);
        } catch (error) {
          console.error("[Atlas] podcasts:", error.message);
          const status = error.message.includes("Invalid") ? 400 : 500;
          return response
            .status(status)
            .json({ error: "Atlas could not do this. Try again." });
        }
      }
    );

  route("get", "", ({ workspace }) => ({
    podcasts: listPodcastJobs(workspace),
  }));

  route("post", "", async ({ request, response, workspace, user }) => {
    const place = newJobFolder();
    const refuse = (error) => {
      fs.rmSync(place.folder, { recursive: true, force: true });
      response.status(400).json({ error });
    };
    const job = { workspace, userId: user?.id, place };
    if (!request.is("multipart/form-data")) {
      const address = String(reqBody(request).url ?? "").trim();
      if (!/^https?:\/\/\S+$/i.test(address))
        return refuse("Enter a link that starts with https://");
      return addPodcastJob({ ...job, address });
    }
    let file;
    try {
      file = await receiveFile(request, response, place);
    } catch (error) {
      return refuse(
        error.code === "LIMIT_FILE_SIZE"
          ? "This file is larger than 300 MB. Atlas cannot add it."
          : "The file did not arrive. Try again."
      );
    }
    if (!file) return refuse("Choose a sound file.");
    // Multer reads names as latin1.
    const filename = Buffer.from(file.originalname, "latin1").toString("utf8");
    return addPodcastJob({ ...job, filename });
  });

  route("post", "/:id/episode", ({ request, workspace }) =>
    pickEpisode(workspace, request.params.id, Number(reqBody(request).number))
  );

  route("post", "/:id/start", ({ request, workspace }) =>
    startPodcastJob(workspace, request.params.id, reqBody(request).title)
  );

  route("delete", "/:id", async ({ request, workspace }) =>
    (await removePodcastJob(workspace, request.params.id))
      ? { podcasts: listPodcastJobs(workspace) }
      : null
  );
}

module.exports = { atlasPodcastEndpoints };
