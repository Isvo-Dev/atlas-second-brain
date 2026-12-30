const { reqBody } = require("../http");
const { holdsNormalChats } = require("./normalChats");

/**
 * The normal chats are kept in a workspace named General Chat, which no list
 * shows. Another workspace with that name would be hidden too. The new
 * workspace window has the same check, in frontend/src/atlas/chatScope.mjs.
 */
const RESERVED = /^[\W_]*general[\W_]+chat[\W_]*$/i;
const NAME_TAKEN =
  "Atlas keeps your normal chats under this name. Choose another name.";

/**
 * @param {Object} props
 * @param {string} [props.name] - the wanted name
 * @param {Object|null} props.holder - the workspace of the normal chats, if there is one
 * @param {Object|null} [props.renamed] - the workspace that gets the name, or none for a new one
 */
function nameIsTaken({ name, holder, renamed = null }) {
  if (typeof name !== "string" || !RESERVED.test(name)) return false;
  return renamed ? !holdsNormalChats(renamed) : Boolean(holder);
}

/** Refuses the name in the way the pages of Atlas read that nothing was saved. */
async function refuseReservedName(request, response, next, status = 200) {
  const { Workspace } = require("../../models/workspace");
  const { name } = reqBody(request);
  if (typeof name !== "string" || !RESERVED.test(name)) return next();
  const { slug } = request.params;
  const find = (clause) => Workspace.get(clause, { includeDocuments: false });
  const holder = await find({
    OR: [{ slug: "general-chat" }, { name: "General Chat" }],
  });
  const renamed = slug ? await find({ slug }) : null;
  if (!nameIsTaken({ name, holder, renamed })) return next();
  // The admin page reads `error`, the others read `message`.
  response
    .status(status)
    .json({ workspace: null, message: NAME_TAKEN, error: NAME_TAKEN });
}

/** The same for programs with an API key, which read the status first. */
const refuseReservedNameToPrograms = (request, response, next) =>
  refuseReservedName(request, response, next, 400);

module.exports = {
  nameIsTaken,
  refuseReservedName,
  refuseReservedNameToPrograms,
};
