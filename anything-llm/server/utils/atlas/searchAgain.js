// Puts every source back into the search index of its own workspace, from its
// saved text. A backup holds the texts, but not the index. Only the index and
// its list of entries (document_vectors) change: no source is added or deleted.
const { Document } = require("../../models/documents");
const { DocumentVectors } = require("../../models/vectors");
const { Workspace } = require("../../models/workspace");
const { safeJsonParse } = require("../http");
const { fileData } = require("../files");
const {
  getEmbeddingEngineSelection,
  getVectorDbClass,
  toChunks,
} = require("../helpers");
const { checkReading } = require("./readableText");
const { restoreFromVault } = require("./vaultText");

const IDLE = {
  state: "idle",
  total: 0,
  done: 0,
  added: 0,
  already: 0,
  skipped: [],
  failed: [],
  error: null,
};
let job = IDLE;

const modelName = () =>
  process.env.EMBEDDING_MODEL_PREF || "that is built into Atlas";
const isWorking = () => ["running", "stopping"].includes(job.state);

function searchAgainStatus() {
  return { ...job, model: modelName() };
}

function stopSearchAgain() {
  if (job.state === "running") job.state = "stopping";
  return searchAgainStatus();
}

/** Returns at once. Read the progress with `searchAgainStatus`. */
function startSearchAgain() {
  if (!isWorking()) {
    job = { ...IDLE, state: "running", skipped: [], failed: [] };
    work(job).catch((error) => {
      console.error("[Atlas] search again:", error.message);
      job.state = "failed";
      job.error = "Atlas could not finish. Try again.";
    });
  }
  return searchAgainStatus();
}

async function modelAnswers() {
  try {
    const vector = await getEmbeddingEngineSelection().embedTextInput("Atlas");
    return vector?.length > 0;
  } catch (error) {
    console.error("[Atlas] search again, model:", error.message);
    return false;
  }
}

/** Whether every entry of this source is in the index of this workspace. */
async function isSearchable(index, slug, docId) {
  const ids = (await DocumentVectors.where({ docId })).map((v) => v.vectorId);
  const { client } = await index.connect();
  if (!ids.length || !(await index.namespaceExists(client, slug))) return false;
  const table = await client.openTable(slug);
  let found = 0;
  for (const some of toChunks(ids, 1000))
    found += await table.countRows(
      `id IN (${some.map((id) => `'${id}'`).join(",")})`
    );
  return found === ids.length;
}

async function removeFromIndex(index, slug, docId) {
  await index.deleteDocumentsFromNamespace(slug, [docId]);
  await DocumentVectors.delete({ docId });
}

async function work(run) {
  const index = getVectorDbClass();
  if (index.name !== "LanceDb") {
    run.state = "failed";
    run.error = "This works only with the search index that comes with Atlas.";
    return;
  }

  const sources = [];
  for (const workspace of await Workspace.where())
    for (const { docId } of await Document.forWorkspace(workspace.id))
      sources.push({ docId, workspace });
  run.total = sources.length;

  for (const { docId, workspace } of sources) {
    if (run.state === "stopping") {
      run.state = "stopped";
      return;
    }

    const { slug } = workspace;
    const find = () => Document.get({ docId, workspaceId: workspace.id });
    // It can be deleted since the list was made.
    const source = await find();
    if (!source) {
      run.done++;
      continue;
    }
    const note = (reason) => ({
      title: safeJsonParse(source.metadata, {})?.title || source.filename,
      workspace: workspace.name || slug,
      reason,
    });

    try {
      const data =
        (await fileData(source.docpath).catch(() => null)) ??
        restoreFromVault(source, slug);
      if (typeof data?.pageContent !== "string") {
        run.failed.push(note("its saved text is missing, so add it again"));
      } else if (!checkReading(data.pageContent).readable) {
        run.skipped.push(note("no readable text"));
      } else if (await isSearchable(index, slug, docId)) {
        run.already++;
      } else {
        await removeFromIndex(index, slug, docId);
        const { vectorized, error } = await index.addDocumentToNamespace(
          slug,
          { ...data, docId },
          source.docpath
        );
        if (!vectorized) throw new Error(error || "Unknown error");
        if (await find()) run.added++;
        else await removeFromIndex(index, slug, docId);
      }
    } catch (error) {
      console.error("[Atlas] search again, one source:", error.message);
      // One faulty source, or no model any more? Then every other one would fail too.
      if (!(await modelAnswers())) return withoutModel(run);
      run.failed.push(note("the search model could not process it"));
    }
    run.done++;
  }
  run.state = "done";
}

function withoutModel(run) {
  run.state = "failed";
  run.error = `Atlas could not reach the search model ${modelName()}. Start it, then try again.`;
}

module.exports = { startSearchAgain, stopSearchAgain, searchAgainStatus };
