const { reqBody } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexPermissionValid,
  PERMISSIONS,
} = require("../utils/middleware/multiUserProtected");
const { readAtlasConfig } = require("../utils/atlas/config");
const { resolveWorkspaceBySlug } = require("../utils/atlas/documents");
const {
  holdsNormalChats,
  NO_SOURCES_HERE,
} = require("../utils/atlas/normalChats");
const {
  searchInternet,
  activeSources,
} = require("../utils/atlas/internetSearch");
const { addPage, AddPageError } = require("../utils/atlas/addPage");
const { rememberResults } = require("../utils/atlas/internetSearch/remembered");
const {
  aboutVideo,
  videoAddress,
  youtubeSearchPage,
} = require("../utils/atlas/internetSearch/youtube");
const { publicFetch } = require("../utils/atlas/internetSearch/publicFetch");
const {
  addResults,
  listAdds,
  stopAdd,
} = require("../utils/atlas/researchAdds");

const { overviewOf } = require("../utils/atlas/internetSearch/overview");
const { askLocalModel } = require("../utils/atlas/videoNotes");

const IS_OFF = "Internet search is off.";
const PER_KIND = 8;

/** Search papers, books, blogs and discussions, and put finds on a Shelf. */
function findEndpoints(app) {
  /** What the page says before anything is sent. This asks no service. */
  app.get("/atlas/find", [validatedRequest], (_request, response) =>
    response.status(200).json({
      on: readAtlasConfig().internetSearch,
      services: activeSources().map(({ label, kinds, asks }) => ({
        label,
        kinds,
        asks: asks ?? [label],
      })),
      openAlex: activeSources().some(({ id }) => id === "openAlex"),
      youtube: activeSources().some(({ id }) => id === "youtube"),
    })
  );

  // The words are in the body, so they are in no address and no log.
  app.post("/atlas/find", [validatedRequest], async (request, response) => {
    const stop = new AbortController();
    response.on("close", () => stop.abort());
    try {
      const { query, kinds } = reqBody(request);
      const found = await searchInternet({
        query: typeof query === "string" ? query : "",
        kinds: Array.isArray(kinds) ? kinds.map(String).slice(0, 10) : [],
        // This page belongs to no workspace: only words that a person typed
        // into it are sent. The switch is the yes, and it is off at the start.
        policy: {
          internetSearch: readAtlasConfig().internetSearch,
          client: false,
        },
        perKind: PER_KIND,
        signal: stop.signal,
      });
      rememberResults(found.results);
      return response
        .status(200)
        .json({ ...found, youtubeSearch: youtubeSearchPage(query) });
    } catch (error) {
      if (stop.signal.aborted) return;
      if (error.code === "SEARCH_REFUSED")
        return response.status(403).json({ error: IS_OFF });
      if (error.code === "EMPTY_QUERY")
        return response.status(400).json({ error: error.message });
      console.error(`[Atlas] The internet search failed (${error.name}).`);
      return response
        .status(500)
        .json({ error: "The search did not work. Try again." });
    }
  });

  // A video that the person found on YouTube. YouTube gets only its address.
  app.post(
    "/atlas/find/video",
    [validatedRequest],
    async (request, response) => {
      const refuse = (status, error) => response.status(status).json({ error });
      if (!readAtlasConfig().internetSearch) return refuse(403, IS_OFF);
      const url = videoAddress(reqBody(request)?.address);
      if (!url)
        return refuse(
          422,
          "This is not the address of a YouTube video. Copy it from the address bar or with Share."
        );
      const known = await aboutVideo(url, {
        signal: AbortSignal.timeout(20_000),
        fetchImpl: publicFetch,
      }).catch(() => undefined);
      if (known === null)
        return refuse(422, "This video is private or no longer there.");
      if (!known)
        return refuse(502, "YouTube did not answer. Try again later.");
      const result = {
        title: String(known.title).slice(0, 300),
        url,
        authors: [String(known.channel ?? "").slice(0, 200)].filter(Boolean),
        date: "unknown",
        kind: "video",
        source: "YouTube",
        extract: "",
      };
      rememberResults([result]);
      return response.status(200).json({ result });
    }
  );

  // Made by the model on this computer, from texts that the search brought.
  app.post(
    "/atlas/find/overview",
    [validatedRequest],
    async (request, response) => {
      const stop = new AbortController();
      response.on("close", () => stop.abort());
      try {
        const { query, urls } = reqBody(request);
        const points = await overviewOf(
          {
            query: String(query ?? "").slice(0, 300),
            urls: Array.isArray(urls) ? urls.map(String).slice(0, 100) : [],
            signal: stop.signal,
          },
          askLocalModel
        );
        if (points.length) return response.status(200).json({ points });
        return response.status(422).json({
          error:
            "The short texts do not say enough for a summary. Open a result, or add it to your library.",
        });
      } catch (error) {
        if (stop.signal.aborted) return;
        console.error("[Atlas] Research overview:", error.message);
        return response.status(503).json({
          error: "The AI model on this computer did not answer. Try again.",
        });
      }
    }
  );

  /** What is being added to one workspace. Every route sees only its own workspace. */
  const addsRoute = (method, path, handle) =>
    app[method](
      `/atlas/workspaces/:slug/research${path}`,
      [validatedRequest, flexPermissionValid(PERMISSIONS.documentsManage)],
      async (request, response) => {
        try {
          const { workspace, user } = await resolveWorkspaceBySlug(
            request.params.slug,
            request,
            response
          );
          if (!workspace)
            return response
              .status(404)
              .json({ error: "This workspace was not found." });
          if (holdsNormalChats(workspace))
            return response.status(400).json({ error: NO_SOURCES_HERE });
          return await handle({ request, response, workspace, user });
        } catch (error) {
          console.error("[Atlas] Research:", error.message);
          return response
            .status(500)
            .json({ error: "Atlas could not do this. Try again." });
        }
      }
    );
  addsRoute("get", "", ({ response, workspace }) =>
    response.status(200).json({ adds: listAdds(workspace) })
  );
  addsRoute("post", "", ({ request, response, workspace, user }) => {
    if (!readAtlasConfig().internetSearch)
      return response.status(403).json({ error: IS_OFF });
    const { urls } = reqBody(request);
    const wanted = Array.isArray(urls)
      ? urls.filter((url) => typeof url === "string" && url)
      : [];
    if (!wanted.length)
      return response.status(400).json({ error: "Tick a result first." });
    return response.status(200).json({
      adds: addResults({ workspace, userId: user?.id ?? null, urls: wanted }),
    });
  });
  addsRoute("delete", "/:id", async ({ request, response, workspace }) => {
    const adds = await stopAdd(workspace, request.params.id);
    return adds
      ? response.status(200).json({ adds })
      : response.status(404).json({ error: "This is not being added here." });
  });

  app.post(
    "/atlas/workspaces/:slug/add-page",
    [validatedRequest, flexPermissionValid(PERMISSIONS.documentsManage)],
    async (request, response) => {
      try {
        // This opens a website, so the switch counts here as well.
        if (!readAtlasConfig().internetSearch)
          return response.status(403).json({ error: IS_OFF });
        const { workspace, user } = await resolveWorkspaceBySlug(
          request.params.slug,
          request,
          response
        );
        if (!workspace)
          return response
            .status(404)
            .json({ error: "This workspace was not found." });
        if (holdsNormalChats(workspace))
          return response.status(400).json({ error: NO_SOURCES_HERE });
        const { already } = await addPage({
          workspace,
          address: String(reqBody(request)?.address ?? ""),
          userId: user?.id ?? null,
        });
        return response.status(200).json({ success: true, already });
      } catch (error) {
        const known = error instanceof AddPageError;
        if (!known) console.error("[Atlas] Adding a page failed:", error);
        return response.status(known ? 422 : 500).json({
          error: known ? error.message : "The page could not be added.",
        });
      }
    }
  );
}

module.exports = { findEndpoints };
