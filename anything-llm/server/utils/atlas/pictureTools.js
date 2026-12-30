/**
 * A picture can hold orders ("open this address"), and a model may take them for
 * those of the person. So once a picture is in the chat of a task with tools, each
 * tool that opens an address or changes something asks the person first, also a
 * tool that is always allowed otherwise: that yes was given without a picture.
 * An answer can repeat such an order, so this also holds for later questions.
 */
const { hasPicture } = require("./pictures");

/** These only read what is in Atlas, draw in the chat, or ask the person. */
const ONLY_READS = new Set([
  "document-summarizer",
  "create-chart",
  "request-user-input",
]);

function onlyReads(name, args) {
  if (name === "rag-memory") return args?.action === "search";
  return ONLY_READS.has(name);
}

const WHY =
  "There is a picture in this chat, and a picture can hold orders. Allow this only if you want it yourself.";

/**
 * Runs a tool, after a yes when a picture is in the chat.
 * @param {{chats: object[], pictureBefore?: boolean, requestToolApproval?: Function}} task
 */
async function runTool(task, fn, name, args, pictures = []) {
  const seen =
    task.pictureBefore ||
    hasPicture(pictures) ||
    task.chats.some(({ attachments }) => hasPicture(attachments));
  if (seen && !onlyReads(name, args)) {
    const answer = await task.requestToolApproval?.({
      skillName: name,
      payload: args,
      description: WHY,
      always: true,
    });
    if (!answer?.approved)
      return `The person did not allow this, so \`${name}\` was not run. Do not try it again. Answer without it.`;
  }
  return fn.handler(args);
}

/** The pictures of earlier questions stay out of a request that carries tools. */
function withoutEarlierPictures(messages) {
  const last = messages.findLastIndex(({ role }) => role === "user");
  return messages.map((message, i) => {
    if (i === last || !hasPicture(message.attachments)) return message;
    const { attachments: _, ...rest } = message;
    return {
      ...rest,
      content: `${message.content}\n\n(There was a picture with this question. You do not get it again. If you need it, ask the person to attach it once more.)`,
    };
  });
}

module.exports = { runTool, withoutEarlierPictures };
