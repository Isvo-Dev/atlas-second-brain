const { v4: uuidv4 } = require("uuid");
const { DocumentManager } = require("../DocumentManager");
const { WorkspaceChats } = require("../../models/workspaceChats");
const { WorkspaceParsedFiles } = require("../../models/workspaceParsedFiles");
const { getVectorDbClass, resolveProviderConnector } = require("../helpers");
const { safeJsonParse } = require("../http");
const { addChatCostToMetrics } = require("../helpers/modelPricing");
const {
  convertToPromptHistory,
  writeResponseChunk,
} = require("../helpers/chat/responses");
const { abortConnectorOnClientDisconnect } = require("../helpers/abortSignals");
const { grepAgents } = require("./agents");
const {
  grepCommand,
  VALID_COMMANDS,
  chatPrompt,
  recentChatHistory,
  sourceIdentifier,
} = require("./index");
const {
  resolveReasoningEffort,
  usesModelRouter,
} = require("../helpers/reasoningEffort");
const { SlashCommandPresets } = require("../../models/slashCommandsPresets");
const { searchWords } = require("../atlas/skills");
const {
  AskedSourceError,
  splitAttachments,
  findSource,
  contextWithSource,
} = require("../atlas/askedSource");
const {
  PICTURE_IN_TEMPORARY,
  PICTURE_NEEDS_YES,
  ScopeError,
  isGeneral,
  labelled,
  picturesMayGo,
  planScope,
  restsOnPicture,
  scopeRecord,
  searchScope,
  splitScope,
} = require("../atlas/generalScope");
const {
  searching,
  reading,
  readingPicture,
} = require("../atlas/answerProgress");
const {
  PAST,
  PictureError,
  assertReadsPictures,
  hasPicture,
  installedReader,
  modelFor,
  pictureUse,
  questionAboutPicture,
  sayWhich,
  splitReader,
  withReader,
} = require("../atlas/pictures");
const {
  hideReplaced,
  splitReplaced,
  withoutReplaced,
} = require("../atlas/replacedAnswer");
const { isTemporary } = require("../atlas/temporaryChat");
const { Document } = require("../../models/documents");
const { withDisagreeRule } = require("../atlas/sourcesDisagree");
const { withPages } = require("../atlas/factPage");
const { withoutRemoved } = require("../atlas/removedSources");
const { chatFirst } = require("../atlas/chatFirst");

const VALID_CHAT_MODE = ["automatic", "chat", "query"];

async function streamChatWithWorkspace(
  response,
  workspace,
  message,
  chatMode = "automatic",
  user = null,
  thread = null,
  attachments = [],
  sessionReasoningEffort = null
) {
  const uuid = uuidv4();
  // Routed workspaces show no reasoning controls, so a stored effort is
  // never applied to whichever model the router picks.
  if (usesModelRouter(workspace)) sessionReasoningEffort = null;
  const { rest, request: scopeRequest } = splitScope(attachments);
  const { rest: marked, reader } = splitReader(rest);
  const { rest: sent, replaces } = splitReplaced(marked);
  const { files, request: sourceRequest } = splitAttachments(sent);
  attachments = files;
  const updatedMessage = await grepCommand(message, user);

  if (Object.keys(VALID_COMMANDS).includes(updatedMessage)) {
    const data = await VALID_COMMANDS[updatedMessage](
      workspace,
      message,
      uuid,
      user,
      thread,
      response,
      attachments
    );
    writeResponseChunk(response, data);
    return;
  }

  // "Ask about this": nothing goes to a model unless the source is in this workspace.
  let askedSource = null;
  if (sourceRequest) {
    try {
      askedSource = await findSource(workspace, sourceRequest);
    } catch (error) {
      if (!(error instanceof AskedSourceError)) throw error;
      return writeResponseChunk(response, {
        id: uuid,
        type: "abort",
        textResponse: null,
        sources: [],
        close: true,
        error: error.message,
      });
    }
  }

  const stopWith = (error) =>
    writeResponseChunk(response, {
      id: uuid,
      type: "abort",
      textResponse: null,
      sources: [],
      close: true,
      error,
    });

  const aboutPicture = hasPicture(attachments);
  // The question and its picture stay in the chat, also after a reload.
  const stopForPicture = async (error) => {
    if (!(error instanceof PictureError)) throw error;
    const { chat } =
      replaces === null
        ? await WorkspaceChats.new({
            workspaceId: workspace.id,
            prompt: message,
            response: {
              text: "",
              sources: [],
              type: chatMode,
              attachments,
              ...(askedSource
                ? {
                    askedSource: {
                      docId: askedSource.docId,
                      title: askedSource.title,
                      workspace: workspace.slug,
                    },
                  }
                : {}),
              pictureOffer: {
                reason: error.message,
                model: error.pictureModel,
              },
            },
            threadId: thread?.id || null,
            user,
          })
        : { chat: { id: replaces } };
    return writeResponseChunk(response, {
      chatId: chat?.id ?? null,
      id: uuid,
      type: "abort",
      textResponse: null,
      sources: [],
      close: true,
      error: error.message,
      pictureModel: error.pictureModel,
    });
  };
  try {
    if (reader !== null) {
      // One click picked this model for this question, so it also gets no tools.
      // The thinking level of the page belongs to the model of the workspace.
      workspace = await withReader(workspace, reader);
      sessionReasoningEffort = null;
    } else if (aboutPicture) {
      await assertReadsPictures(workspace, { message: updatedMessage });
    }
    if (
      aboutPicture &&
      !(await picturesMayGo({
        workspace: modelFor(workspace, updatedMessage),
        request: scopeRequest,
      }))
    )
      throw new PictureError(
        isTemporary(thread) ? PICTURE_IN_TEMPORARY : PICTURE_NEEDS_YES,
        await installedReader()
      );
  } catch (error) {
    return stopForPicture(error);
  }

  // If is agent enabled chat we will exit this flow early.
  const isAgentChat =
    reader === null &&
    // A talk with one source uses no tools: they could read other sources.
    !(askedSource && sourceRequest.only === true) &&
    (await grepAgents({
      uuid,
      response,
      message: updatedMessage,
      user,
      workspace,
      thread,
      attachments,
      askedSource,
      // A yes to pictures alone names no workspaces.
      wide: isGeneral(workspace) && Boolean(scopeRequest?.workspaces?.length),
      aboutPicture,
      replaces,
      reasoningEffort: sessionReasoningEffort,
    }));
  if (isAgentChat) return;

  // The other workspaces that the general chat may read for this question.
  let scope;
  try {
    scope = await planScope({ workspace, request: scopeRequest, user });
  } catch (error) {
    if (!(error instanceof ScopeError)) throw error;
    return stopWith(error.message);
  }
  const wide = scope.length > 0;

  const {
    connector: LLMConnector,
    routingMetadata,
    prefetchedContext,
    error: routerError,
  } = await resolveLLMConnector({
    workspace,
    message: updatedMessage,
    user,
    thread,
    attachments,
  });

  if (routerError) {
    return writeResponseChunk(response, {
      id: uuid,
      type: "abort",
      textResponse: null,
      sources: [],
      close: true,
      error: routerError,
    });
  }

  // Stopping the generation (or closing the tab) should stop the provider
  // generating too, not just stop us reading the response.
  abortConnectorOnClientDisconnect(response, LLMConnector);

  if (routingMetadata?.routedTo?.shouldNotify) {
    writeResponseChunk(response, {
      uuid: `${uuid}:route`,
      type: "modelRouteNotification",
      routedTo: routingMetadata.routedTo,
    });
  }

  const VectorDb = getVectorDbClass();

  const messageLimit = workspace?.openAiHistory ?? 20;
  const hasVectorizedSpace = await VectorDb.hasNamespace(workspace.slug);
  const embeddingsCount = await VectorDb.namespaceCount(workspace.slug);

  // User is trying to query-mode chat a workspace that has no data in it - so
  // we should exit early as no information can be found under these conditions.
  if (
    (!hasVectorizedSpace || embeddingsCount === 0) &&
    chatMode === "query" &&
    !askedSource &&
    !aboutPicture &&
    !wide
  ) {
    const textResponse =
      workspace?.queryRefusalResponse ??
      "There is no relevant information in this workspace to answer your query.";
    writeResponseChunk(response, {
      id: uuid,
      type: "textResponse",
      textResponse,
      sources: [],
      attachments,
      close: true,
      error: null,
    });
    await WorkspaceChats.new({
      workspaceId: workspace.id,
      prompt: message,
      response: {
        text: textResponse,
        sources: [],
        type: chatMode,
        attachments,
      },
      threadId: thread?.id || null,
      include: false,
      user,
    });
    return;
  }

  // If we are here we know that we are in a workspace that is:
  // 1. Chatting in "chat" mode and may or may _not_ have embeddings
  // 2. Chatting in "query" mode and has at least 1 embedding, or a picture with the question
  let completeText;
  let metrics = {};
  let contextTexts = [];
  let sources = [];
  let pinnedDocIdentifiers = [];

  // If the router pre-fetched context we can reuse it; otherwise fetch fresh.
  let {
    rawHistory,
    chatHistory,
    pinnedDocs: prefetchedPinnedDocs,
    parsedFiles: prefetchedParsedFiles,
  } = (!isGeneral(workspace) && prefetchedContext) ||
  (await recentChatHistory({
    user,
    workspace,
    thread,
    messageLimit,
    scope: scope.map(({ slug }) => slug),
    scopeRequest,
  }));
  if (replaces !== null) {
    rawHistory = withoutReplaced(rawHistory, replaces);
    chatHistory = convertToPromptHistory(rawHistory);
  }

  // Pinned docs — reuse pre-fetched if available, otherwise fetch with token cap.
  const pinnedDocs =
    prefetchedPinnedDocs ??
    (await new DocumentManager({
      workspace,
      maxTokens: LLMConnector.promptWindowLimit(),
    }).pinnedDocs());
  const askedIdentifier = askedSource && sourceIdentifier(askedSource.data);
  if (askedSource) pinnedDocIdentifiers.push(askedIdentifier);
  pinnedDocs.forEach((doc) => {
    const { pageContent, ...metadata } = doc;
    const identifier = sourceIdentifier(doc);
    if (identifier === askedIdentifier) return; // It is read as the attached source.
    pinnedDocIdentifiers.push(identifier);
    contextTexts.push(doc.pageContent);
    sources.push({
      text:
        pageContent.slice(0, 1_000) + "...continued on in source document...",
      ...metadata,
    });
  });

  // Parsed files — reuse pre-fetched if available, otherwise fetch fresh.
  const parsedFiles =
    prefetchedParsedFiles ??
    (await WorkspaceParsedFiles.getContextFiles(
      workspace,
      thread || null,
      user || null
    ));
  parsedFiles.forEach((doc) => {
    const { pageContent, ...metadata } = doc;
    contextTexts.push(doc.pageContent);
    sources.push({
      text:
        pageContent.slice(0, 1_000) + "...continued on in source document...",
      ...metadata,
    });
  });

  const searchInput = searchWords(
    message,
    updatedMessage,
    await SlashCommandPresets.getUserPresets(user?.id)
  );
  // A talk with one source: nothing else reaches the model.
  const onlyAsked = Boolean(askedSource) && sourceRequest.only === true;
  const report = (step) => step && writeResponseChunk(response, step);
  if (wide || embeddingsCount !== 0) {
    // A question over several workspaces counts the sources of all of them.
    const searched = wide
      ? {
          workspace: { slug: { in: [workspace, ...scope].map((w) => w.slug) } },
        }
      : { workspaceId: workspace.id };
    report(searching(uuid, onlyAsked ? 1 : await Document.count(searched)));
  }

  let vectorSearchResults;
  try {
    vectorSearchResults = wide
      ? await searchScope({
          scope,
          workspace,
          input: searchInput,
          connector: LLMConnector,
          VectorDb,
        })
      : embeddingsCount !== 0
        ? await VectorDb.performSimilaritySearch({
            namespace: workspace.slug,
            input: searchInput,
            LLMConnector,
            similarityThreshold: workspace?.similarityThreshold,
            topN: workspace?.topN,
            filterIdentifiers: pinnedDocIdentifiers,
            rerank: workspace?.vectorSearchMode === "rerank",
          })
        : {
            contextTexts: [],
            sources: [],
            message: null,
          };
  } catch (error) {
    if (!(error instanceof ScopeError)) throw error;
    return stopWith(error.message);
  }

  // Failed similarity search if it was run at all and failed.
  if (!!vectorSearchResults.message) {
    writeResponseChunk(response, {
      id: uuid,
      type: "abort",
      textResponse: null,
      sources: [],
      close: true,
      error: vectorSearchResults.message,
    });
    return;
  }

  // No source fits, so the answer rests on the picture. Passages of earlier
  // questions stay out then, or the page would say something untrue.
  const pictureAlone =
    aboutPicture &&
    !askedSource &&
    contextTexts.length === 0 &&
    vectorSearchResults.sources.length === 0;

  const { fillSourceWindow } = require("../helpers/chat");
  const filledSources = fillSourceWindow({
    nDocs: workspace?.topN || 4,
    searchResults: vectorSearchResults.sources,
    history: pictureAlone
      ? []
      : await withoutRemoved({ history: rawHistory, workspace, VectorDb }),
    filterIdentifiers: pinnedDocIdentifiers,
  });
  // What the chat keeps about its scope.
  const savedScope = wide
    ? scopeRecord({
        scope,
        sources: filledSources.sources,
        history: rawHistory,
      })
    : {};
  filledSources.contextTexts = filledSources.sources.map(labelled);

  // Why does contextTexts get all the info, but sources only get current search?
  // This is to give the ability of the LLM to "comprehend" a contextual response without
  // populating the Citations under a response with documents the user "thinks" are irrelevant
  // due to how we manage backfilling of the context to keep chats with the LLM more correct in responses.
  // If a past citation was used to answer the question - that is visible in the history so it logically makes sense
  // and does not appear to the user that a new response used information that is otherwise irrelevant for a given prompt.
  // TLDR; reduces GitHub issues for "LLM citing document that has no answer in it" while keep answers highly accurate.
  // For an attached source: every other text with its source, best first.
  const otherContext = [
    ...contextTexts.map((text, i) => ({
      text,
      source: sources[i],
      whole: true,
    })),
    ...filledSources.contextTexts.map((text, i) => ({
      text,
      source:
        vectorSearchResults.sources.find(
          (s) => s.text === filledSources.sources[i].text
        ) ?? null,
    })),
  ];
  contextTexts = [...contextTexts, ...filledSources.contextTexts];
  sources = [...sources, ...vectorSearchResults.sources];

  // If in query mode and no context chunks are found from search, backfill, or pins -  do not
  // let the LLM try to hallucinate a response or use general knowledge and exit early
  if (
    chatMode === "query" &&
    contextTexts.length === 0 &&
    !askedSource &&
    !pictureAlone
  ) {
    const textResponse =
      workspace?.queryRefusalResponse ??
      "There is no relevant information in this workspace to answer your query.";
    writeResponseChunk(response, {
      id: uuid,
      type: "textResponse",
      textResponse,
      sources: [],
      close: true,
      error: null,
    });

    await WorkspaceChats.new({
      workspaceId: workspace.id,
      prompt: message,
      response: {
        text: textResponse,
        sources: [],
        type: chatMode,
        attachments,
      },
      threadId: thread?.id || null,
      include: false,
      user,
    });
    return;
  }

  // Reuse the system prompt from routing pre-fetch when available.
  const instructions =
    prefetchedContext?.systemPrompt ??
    (await chatPrompt(workspace, user, {
      prompt: updatedMessage,
      rawHistory,
    }));
  // An attached source has a rule of its own, beside the question.
  const systemPrompt = askedSource
    ? instructions
    : withDisagreeRule(instructions, contextTexts);

  // What the chat keeps about the attached source.
  let savedSource = {};
  let userPrompt = updatedMessage;
  let given = {
    passages: filledSources.contextTexts.length,
    whole: pinnedDocs.length + parsedFiles.length,
  };
  if (askedSource) {
    const { docId, title } = askedSource;
    const context = await contextWithSource({
      only: onlyAsked,
      workspace,
      source: askedSource,
      question: updatedMessage,
      searchInput,
      systemPrompt,
      connector: LLMConnector,
      others: otherContext,
      history: rawHistory,
    });
    ({ userPrompt, contextTexts, sources, rawHistory, chatHistory, given } =
      context);
    savedSource = {
      askedSource: {
        docId,
        title,
        workspace: workspace.slug,
        part: context.part,
        ...(onlyAsked && { only: true }),
      },
    };
  }
  const picture = pictureUse({
    asked: aboutPicture,
    earlier: chatHistory.some((said) => hasPicture(said.attachments)),
    sources: !pictureAlone,
    sourcesBefore: sourcesInChat(rawHistory),
    past: rawHistory.some(restsOnPicture),
  });
  const savedPicture = picture ? { picture } : {};
  if (pictureAlone && chatMode === "query")
    userPrompt = questionAboutPicture(updatedMessage);
  else if (
    picture === "chat" ||
    (picture && picture !== PAST && contextTexts.length > 0)
  )
    userPrompt = sayWhich(userPrompt, picture);

  // Pictures from earlier in this chat go to the model again.
  if (reader === null && picture === "earlier") {
    try {
      await assertReadsPictures(workspace, { earlier: true });
    } catch (error) {
      return stopForPicture(error);
    }
  }
  report(pictureAlone ? readingPicture(uuid) : reading(uuid, given));

  // Save the prompt before calling the LLM so it stays in the thread even if
  // the response fails or the user leaves before it finishes.
  const { chat } = await WorkspaceChats.new({
    workspaceId: workspace.id,
    prompt: message,
    response: {
      text: "",
      sources: [],
      type: chatMode,
      attachments,
      ...savedSource,
      ...savedScope,
      ...savedPicture,
    },
    threadId: thread?.id || null,
    user,
  });
  if (chat)
    writeResponseChunk(response, {
      uuid,
      type: "promptChatId",
      chatId: chat.id,
      ...savedPicture,
    });

  // Compress & Assemble message to ensure prompt passes token limit with room for response
  // and build system messages based on inputs and history.
  const messages = await LLMConnector.compressMessages(
    {
      systemPrompt,
      userPrompt,
      contextTexts,
      chatHistory,
      attachments,
    },
    rawHistory
  );

  const reasoningEffort = await resolveReasoningEffort(
    LLMConnector,
    sessionReasoningEffort
  );

  // If streaming is not explicitly enabled for connector
  // we do regular waiting of a response and send a single chunk.
  if (LLMConnector.streamingEnabled() !== true) {
    console.log(
      `\x1b[31m[STREAMING DISABLED]\x1b[0m Streaming is not available for ${LLMConnector.constructor.name}. Will use regular chat method.`
    );
    const { textResponse, metrics: performanceMetrics } =
      await LLMConnector.getChatCompletion(messages, {
        user: user,
        reasoningEffort,
      });

    completeText = textResponse;
    metrics = addChatCostToMetrics(performanceMetrics, {
      routingMetadata,
      workspace,
      connector: LLMConnector,
    });
    writeResponseChunk(response, {
      uuid,
      sources,
      type: "textResponseChunk",
      textResponse: completeText,
      close: true,
      error: false,
      metrics,
    });
  } else {
    const stream = await LLMConnector.streamGetChatCompletion(messages, {
      user: user,
      reasoningEffort,
    });
    completeText = await LLMConnector.handleStream(response, stream, {
      uuid,
      sources,
    });
    metrics = addChatCostToMetrics(stream.metrics, {
      routingMetadata,
      workspace,
      connector: LLMConnector,
    });
  }

  if (completeText?.length > 0) {
    sources = await withPages(sources, {
      question: message,
      answer: completeText,
    });
    const completedChat = {
      workspaceId: workspace.id,
      prompt: message,
      response: {
        text: completeText,
        sources,
        type: chatMode,
        attachments,
        ...savedSource,
        ...savedScope,
        ...savedPicture,
        metrics,
      },
      threadId: thread?.id || null,
      user,
      include: true,
    };
    // The early save can fail, so fall back to creating the row here.
    const { chat: savedChat } = chat
      ? await WorkspaceChats.upsert(chat.id, completedChat)
      : await WorkspaceChats.new(completedChat);
    if (savedChat)
      await hideReplaced(replaces, {
        workspaceId: workspace.id,
        userId: user?.id,
        threadId: thread?.id,
      });

    writeResponseChunk(response, {
      uuid,
      type: "finalizeResponseStream",
      close: true,
      error: false,
      chatId: savedChat?.id,
      sources,
      metrics,
      ...savedPicture,
    });
    return;
  }

  writeResponseChunk(response, {
    uuid,
    type: "finalizeResponseStream",
    close: true,
    error: false,
    metrics,
  });
  return;
}

/** Whether an earlier answer that the model gets came from a source. */
const sourcesInChat = (rows) =>
  rows.some(({ response }) => safeJsonParse(response, {})?.sources?.length > 0);

async function resolveLLMConnector({
  workspace,
  message,
  user,
  thread,
  attachments,
}) {
  try {
    const result = await resolveProviderConnector({
      workspace,
      prompt: message,
      user,
      thread,
      attachments,
    });
    return { ...result, error: null };
  } catch (routerError) {
    return {
      connector: null,
      routingMetadata: null,
      prefetchedContext: null,
      error:
        routerError.name === "OnlineAiOffError"
          ? routerError.message
          : `Model router error: ${routerError.message}`,
    };
  }
}

module.exports = {
  VALID_CHAT_MODE,
  streamChatWithWorkspace: chatFirst(streamChatWithWorkspace),
};
