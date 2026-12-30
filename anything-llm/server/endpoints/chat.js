const { v4: uuidv4 } = require("uuid");
const { reqBody, userFromSession, multiUserMode } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const { PERMISSIONS, userCan } = require("../utils/permissions");
const { Telemetry } = require("../models/telemetry");
const { streamChatWithWorkspace } = require("../utils/chats/stream");
const {
  ROLES,
  flexUserRoleValid,
} = require("../utils/middleware/multiUserProtected");
const { EventLogs } = require("../models/eventLogs");
const { isTemporary } = require("../utils/atlas/temporaryChat");
const {
  validWorkspaceAndThreadSlug,
  validWorkspaceSlug,
} = require("../utils/middleware/validWorkspace");
const { writeResponseChunk } = require("../utils/helpers/chat/responses");
const { User } = require("../models/user");
const { getModelTag } = require("./utils");
const { SlashCommandPresets } = require("../models/slashCommandsPresets");
const { nameNewChat } = require("../utils/atlas/chatNames");
const { readableMessage } = require("../utils/atlas/skills");
const { isSource } = require("../utils/atlas/askedSource");
const { isScope } = require("../utils/atlas/generalScope");
const { sayYes, waitingFor } = require("../utils/atlas/earlierTalk");

/**
 * The attachments sent with a chat, or none when the user may not attach
 * files to a chat. Single-user mode is not limited. A source of the workspace and the
 * scope of a general chat are not uploads, so they always stay.
 * @param {import("express").Response} response
 * @param {Object|null} user
 * @param {Array} [attachments]
 * @returns {Array}
 */
function allowedAttachments(response, user, attachments = []) {
  if (!multiUserMode(response)) return attachments;
  if (userCan(user, PERMISSIONS.documentsAttach)) return attachments;
  return Array.isArray(attachments)
    ? attachments.filter((item) => isSource(item) || isScope(item))
    : [];
}

function chatEndpoints(app) {
  if (!app) return;

  // Whether the earlier talk of a chat waits for a yes before an online model gets it.
  for (const [address, valid] of [
    ["/workspace/:slug/earlier-talk", validWorkspaceSlug],
    [
      "/workspace/:slug/thread/:threadSlug/earlier-talk",
      validWorkspaceAndThreadSlug,
    ],
  ]) {
    const guards = [validatedRequest, flexUserRoleValid([ROLES.all]), valid];
    const chatOf = async (request, response) => ({
      workspace: response.locals.workspace,
      thread: response.locals.thread ?? null,
      user: await userFromSession(request, response),
    });
    const listed = (provider) =>
      typeof provider === "string" && provider ? [provider] : undefined;
    app.get(address, guards, async (request, response) => {
      try {
        const chat = await chatOf(request, response);
        const waiting = await waitingFor(chat, listed(request.query.provider));
        response.status(200).json({ waiting });
      } catch (error) {
        console.error(error);
        response.sendStatus(500);
      }
    });
    app.post(address, guards, async (request, response) => {
      try {
        const chat = await chatOf(request, response);
        sayYes(chat, listed(reqBody(request).provider));
        response.status(200).json({ success: true });
      } catch (error) {
        console.error(error);
        response.sendStatus(500);
      }
    });
  }

  app.post(
    "/workspace/:slug/stream-chat",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const { message, reasoningEffort = null } = reqBody(request);
        const attachments = allowedAttachments(
          response,
          user,
          reqBody(request).attachments
        );
        const workspace = response.locals.workspace;

        if (typeof message !== "string" || message.trim().length === 0) {
          response.status(400).json({
            id: uuidv4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: "Message is empty.",
          });
          return;
        }

        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("Content-Type", "text/event-stream");
        response.setHeader("Access-Control-Allow-Origin", "*");
        response.setHeader("Connection", "keep-alive");
        response.flushHeaders();

        if (multiUserMode(response) && !(await User.canSendChat(user))) {
          writeResponseChunk(response, {
            id: uuidv4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: `You have met your maximum 24 hour chat quota of ${user.dailyMessageLimit} chats. Try again later.`,
          });
          return;
        }

        await streamChatWithWorkspace(
          response,
          workspace,
          message,
          workspace?.chatMode,
          user,
          null,
          attachments,
          typeof reasoningEffort === "string" ? reasoningEffort : null
        );
        await Telemetry.sendTelemetry("sent_chat", {
          multiUserMode: multiUserMode(response),
          LLMSelection: process.env.LLM_PROVIDER || "openai",
          Embedder: process.env.EMBEDDING_ENGINE || "inherit",
          VectorDbSelection: process.env.VECTOR_DB || "lancedb",
          multiModal: Array.isArray(attachments) && attachments?.length !== 0,
          TTSSelection: process.env.TTS_PROVIDER || "native",
          LLMModel: getModelTag(),
        });

        await EventLogs.logEvent(
          "sent_chat",
          {
            workspaceName: workspace?.name,
            chatModel: workspace?.chatModel || "System Default",
          },
          user?.id
        );
        response.end();
      } catch (e) {
        console.error(e);
        writeResponseChunk(response, {
          id: uuidv4(),
          type: "abort",
          textResponse: null,
          sources: [],
          close: true,
          error: e.message,
        });
        response.end();
      }
    }
  );

  app.post(
    "/workspace/:slug/thread/:threadSlug/stream-chat",
    [
      validatedRequest,
      flexUserRoleValid([ROLES.all]),
      validWorkspaceAndThreadSlug,
    ],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const { message, reasoningEffort = null } = reqBody(request);
        const attachments = allowedAttachments(
          response,
          user,
          reqBody(request).attachments
        );
        const workspace = response.locals.workspace;
        const thread = response.locals.thread;

        if (typeof message !== "string" || message.trim().length === 0) {
          response.status(400).json({
            id: uuidv4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: "Message is empty.",
          });
          return;
        }

        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("Content-Type", "text/event-stream");
        response.setHeader("Access-Control-Allow-Origin", "*");
        response.setHeader("Connection", "keep-alive");
        response.flushHeaders();

        if (multiUserMode(response) && !(await User.canSendChat(user))) {
          writeResponseChunk(response, {
            id: uuidv4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: `You have met your maximum 24 hour chat quota of ${user.dailyMessageLimit} chats. Try again later.`,
          });
          return;
        }

        await streamChatWithWorkspace(
          response,
          workspace,
          message,
          workspace?.chatMode,
          user,
          thread,
          attachments,
          typeof reasoningEffort === "string" ? reasoningEffort : null
        );

        // If thread was renamed emit event to frontend via special `action` response.
        await nameNewChat({
          thread,
          workspace,
          user,
          prompt: readableMessage(
            message,
            await SlashCommandPresets.getUserPresets(user?.id)
          ),
          onRename: (thread) => {
            writeResponseChunk(response, {
              action: "rename_thread",
              thread: {
                slug: thread.slug,
                name: thread.name,
              },
            });
          },
        });

        await Telemetry.sendTelemetry("sent_chat", {
          multiUserMode: multiUserMode(response),
          LLMSelection: process.env.LLM_PROVIDER || "openai",
          Embedder: process.env.EMBEDDING_ENGINE || "inherit",
          VectorDbSelection: process.env.VECTOR_DB || "lancedb",
          multiModal: Array.isArray(attachments) && attachments?.length !== 0,
          TTSSelection: process.env.TTS_PROVIDER || "native",
          LLMModel: getModelTag(),
        });

        await EventLogs.logEvent(
          "sent_chat",
          {
            workspaceName: workspace.name,
            // A chat is named after its first question, and the log outlives it.
            thread: isTemporary(thread) ? null : thread.name,
            chatModel: workspace?.chatModel || "System Default",
          },
          user?.id
        );
        response.end();
      } catch (e) {
        console.error(e);
        writeResponseChunk(response, {
          id: uuidv4(),
          type: "abort",
          textResponse: null,
          sources: [],
          close: true,
          error: e.message,
        });
        response.end();
      }
    }
  );
}

module.exports = { chatEndpoints };
