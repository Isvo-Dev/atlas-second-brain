const { reqBody } = require("../../utils/http");
const { validatedRequest } = require("../../utils/middleware/validatedRequest");
const { resolveWorkspaceBySlug } = require("../../utils/atlas/documents");
const {
  AskedSourceError,
  findSource: findAsked,
} = require("../../utils/atlas/askedSource");
const {
  digestView,
  dismissDigest,
  findSource,
  listDigests,
  startDigest,
  stopDigest,
} = require("../../utils/atlas/digest");
const {
  addLink,
  listLinks,
  removeLink,
} = require("../../utils/atlas/digest/addLink");
const { Document } = require("../../models/documents");

/** The source that a screen names by its id or file name, in this workspace only. */
async function sourceOf(workspace, { docId, filename, docpath }) {
  if (typeof docpath === "string" && docpath)
    return findSource(workspace, docpath);
  try {
    const asked = await findAsked(workspace, {
      workspace: workspace.slug,
      docId,
      filename,
    });
    const row = await Document.get({
      workspaceId: workspace.id,
      docId: asked.docId,
    });
    return row && findSource(workspace, row.docpath);
  } catch (error) {
    if (error instanceof AskedSourceError) return null;
    throw error;
  }
}

/** The summaries of sources. Every route sees only the sources of its own workspace. */
function atlasDigestEndpoints(app) {
  const route = (method, path, handle) =>
    app[method](
      `/atlas/workspaces/:slug/${path}`,
      [validatedRequest],
      async (request, response) => {
        try {
          const { workspace, user } = await resolveWorkspaceBySlug(
            request.params.slug,
            request,
            response
          );
          const answer =
            workspace && (await handle({ request, response, workspace, user }));
          if (response.headersSent) return;
          if (!answer)
            return response
              .status(404)
              .json({ error: "This source is not in this workspace." });
          return response.status(200).json(answer);
        } catch (error) {
          console.error("[Atlas] digest:", error.message);
          return response
            .status(error.message.includes("Invalid") ? 400 : 500)
            .json({ error: "Atlas could not do this. Try again." });
        }
      }
    );

  const listed = async (workspace) => {
    const rows = new Map(
      (await Document.forWorkspace(workspace.id)).map((row) => [
        row.docpath,
        row,
      ])
    );
    return {
      digests: [
        ...listLinks(workspace),
        // The reader opens a source by its id and file name.
        ...listDigests(workspace).map((job) => ({
          ...job,
          docId: rows.get(job.docpath)?.docId ?? null,
          filename: rows.get(job.docpath)?.filename ?? null,
        })),
      ],
    };
  };

  route("get", "digests", ({ workspace }) => listed(workspace));

  route("delete", "digests/:id", ({ request, workspace }) => {
    removeLink(workspace, request.params.id);
    return listed(workspace);
  });

  route("post", "digests/link", ({ request, response, workspace, user }) => {
    const address = String(reqBody(request).url ?? "").trim();
    if (!/^https?:\/\/\S+$/i.test(address) || !URL.canParse(address)) {
      response
        .status(400)
        .json({ error: "Enter a link that starts with https://" });
      return null;
    }
    const { id } = addLink({
      workspace,
      userId: user?.id,
      address,
      onAdded: ({ docpath }) => startDigest({ workspace, docpath }),
    });
    return { id };
  });

  route("get", "digest", async ({ request, workspace }) => {
    const source = await sourceOf(workspace, request.query);
    return source && digestView(workspace, source);
  });

  route("post", "digest", async ({ request, workspace }) => {
    const body = reqBody(request);
    const source = await sourceOf(workspace, body);
    if (!source) return null;
    startDigest({
      workspace,
      docpath: source.docpath,
      title: source.title,
      again: body.again === true,
    });
    return digestView(workspace, source);
  });

  route("post", "digest/stop", async ({ request, workspace }) => {
    const source = await sourceOf(workspace, reqBody(request));
    if (!source) return null;
    await stopDigest(workspace, source.docpath);
    dismissDigest(workspace, source.docpath);
    return digestView(workspace, source);
  });
}

module.exports = { atlasDigestEndpoints };
