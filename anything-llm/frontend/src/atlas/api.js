import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

function cleanHeaders(extra = {}) {
  const raw = { ...baseHeaders(), ...extra };
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v !== null && v !== undefined && v !== "") out[k] = v;
  }
  return out;
}

const earlierTalkOf = (slug, thread) =>
  `/workspace/${slug}${thread ? `/thread/${thread}` : ""}/earlier-talk`;

export async function atlasFetch(path, options = {}) {
  const url = `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
  const isFormData = options.body instanceof FormData;
  const headers = cleanHeaders(
    isFormData
      ? options.headers
      : { "Content-Type": "application/json", ...(options.headers || {}) }
  );

  const response = await fetch(url, {
    cache: "no-cache",
    ...options,
    headers,
  });

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!response.ok) {
    const message =
      data?.error || data?.message || `Atlas API error (${response.status})`;
    const err = new Error(message);
    err.status = response.status;
    err.data = data;
    throw err;
  }

  return data;
}

const topicsPath = (slug, filename) =>
  `/atlas/workspaces/${encodeURIComponent(slug)}/topics/${encodeURIComponent(filename)}`;

export const DEFAULT_ATLAS_CONFIG = {
  theme: "linear-studio",
  density: "compact",
  simplifiedSettings: true,
  showRawSettings: false,
  onlineAi: false,
  internetSearch: false,
  showScopeBanner: true,
  hardwareProfile: "auto",
  features: {
    scopeLock: true,
    hardwarePill: true,
    saveNote: true,
    pdfJump: true,
    backup: true,
    visualShelf: true,
    mindmap3d: true,
    silentReels: true,
    mcpBridge: true,
    // Hidden until the server says that it is on, so it never appears for a moment.
    voice: false,
  },
  workspaceCloudMcp: {},
};

const researchPath = (slug, id) =>
  `/atlas/workspaces/${encodeURIComponent(slug)}/research${id ? `/${id}` : ""}`;
const podcastPath = (slug, id, action = "") =>
  `/atlas/workspaces/${encodeURIComponent(slug)}/podcasts${id ? `/${id}${action}` : ""}`;

const AtlasAPI = {
  async getConfig() {
    const data = await atlasFetch("/atlas/config", { method: "GET" });
    return data?.config ?? data ?? {};
  },

  async updateConfig(patch) {
    const data = await atlasFetch("/atlas/config", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
    return data?.config ?? data ?? {};
  },

  async getHardware() {
    return atlasFetch("/atlas/hardware", { method: "GET" });
  },

  async getWorkspacePolicy(slug) {
    const { policy, skillsOff } = await atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/policy`,
      { method: "GET" }
    );
    return { ...policy, skillsOff };
  },

  async changeWorkspacePolicy(slug, changes) {
    const { policy, skillsOff } = await atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/policy`,
      { method: "PUT", body: JSON.stringify(changes) }
    );
    return { ...policy, skillsOff };
  },

  async getDocumentsMeta(slug) {
    if (!slug) return { documents: [] };
    const data = await atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/documents-meta`,
      { method: "GET" }
    );
    if (Array.isArray(data)) return { documents: data };
    return {
      documents: Array.isArray(data?.documents) ? data.documents : [],
      ...data,
    };
  },

  async uploadDocument(slug, file) {
    const formData = new FormData();
    formData.append("file", file);
    return atlasFetch(`/atlas/workspaces/${encodeURIComponent(slug)}/upload`, {
      method: "POST",
      body: formData,
    });
  },

  /** Which services the search can ask, and whether it is on. Asks none of them. */
  async getFind() {
    return atlasFetch("/atlas/find", { method: "GET" });
  },

  async find({ query, kinds }, signal) {
    return atlasFetch("/atlas/find", {
      method: "POST",
      body: JSON.stringify({ query, kinds }),
      signal,
    });
  },

  /** Title and channel of a YouTube video that a person found. */
  async findVideo(address) {
    return atlasFetch("/atlas/find/video", {
      method: "POST",
      body: JSON.stringify({ address }),
    });
  },

  /** A short text about the results, made on this computer. */
  async findOverview({ query, urls }, signal) {
    return atlasFetch("/atlas/find/overview", {
      method: "POST",
      body: JSON.stringify({ query, urls }),
      signal,
    });
  },

  /** What is being added to this workspace from the Research page. */
  async getResearch(slug) {
    return atlasFetch(researchPath(slug), { method: "GET" });
  },

  async addResearch(slug, urls) {
    return atlasFetch(researchPath(slug), {
      method: "POST",
      body: JSON.stringify({ urls }),
    });
  },

  async stopResearch(slug, id) {
    return atlasFetch(researchPath(slug, id), { method: "DELETE" });
  },

  async addPage(slug, address) {
    return atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/add-page`,
      { method: "POST", body: JSON.stringify({ address }) }
    );
  },

  async ingestReel(slug, { url, title = "", allowNetwork = true }) {
    return atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/ingest-reel`,
      {
        method: "POST",
        body: JSON.stringify({
          url: url?.trim(),
          title: title?.trim() || undefined,
          allow_network: Boolean(allowNetwork),
          allowNetwork: Boolean(allowNetwork),
        }),
      }
    );
  },

  /** Asks X for one public post and adds it as a source. */
  async addPost(slug, url) {
    return atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/add-post`,
      { method: "POST", body: JSON.stringify({ url }) }
    );
  },

  /** The podcast episodes that are being added to this workspace. */
  async getPodcasts(slug) {
    return atlasFetch(podcastPath(slug));
  },

  /** Looks at a link or a sound file. Nothing is saved before startPodcast. */
  async addPodcast(slug, { url, file }) {
    const body = file ? new FormData() : JSON.stringify({ url });
    if (file) body.append("file", file);
    return atlasFetch(podcastPath(slug), { method: "POST", body });
  },

  async pickPodcastEpisode(slug, id, number) {
    return atlasFetch(podcastPath(slug, id, "/episode"), {
      method: "POST",
      body: JSON.stringify({ number }),
    });
  },

  async startPodcast(slug, id, title) {
    return atlasFetch(podcastPath(slug, id, "/start"), {
      method: "POST",
      body: JSON.stringify({ title }),
    });
  },

  /** Stops the work and throws away what there is, or puts an ended one away. */
  async removePodcast(slug, id) {
    return atlasFetch(podcastPath(slug, id), { method: "DELETE" });
  },

  /** Is the source in this workspace, and can the model read all of it? */
  async checkAskedSource(slug, { docId, filename }) {
    return atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/ask-source`,
      { method: "POST", body: JSON.stringify({ docId, filename }) }
    );
  },

  /** The workspaces a normal chat may read, and where its model runs. */
  async getGeneralScope() {
    return atlasFetch("/atlas/general-scope");
  },

  async getSetupCheck() {
    return atlasFetch("/atlas/setup-check");
  },

  async saveNote(
    slug,
    {
      question = "",
      answer = "",
      citations = [],
      title = "",
      acceptOtherWorkspaces,
    }
  ) {
    return atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/save-note`,
      {
        method: "POST",
        body: JSON.stringify({
          workspaceSlug: slug,
          question,
          answer,
          citations,
          title: title || undefined,
          accept_other_workspaces: acceptOtherWorkspaces,
        }),
      }
    );
  },

  /** Compares a saved report (`docId`) or an answer (`chatId`) with the sources of its workspace. */
  async checkReport(slug, { docId, chatId }, signal) {
    return atlasFetch(
      `/atlas/workspaces/${encodeURIComponent(slug)}/check-report`,
      { method: "POST", body: JSON.stringify({ docId, chatId }), signal }
    );
  },

  async getSearchAgain() {
    return atlasFetch("/atlas/search-again", { method: "GET" });
  },

  async startSearchAgain() {
    return atlasFetch("/atlas/search-again/start", { method: "POST" });
  },

  async stopSearchAgain() {
    return atlasFetch("/atlas/search-again/stop", { method: "POST" });
  },

  async getRestore() {
    return atlasFetch("/atlas/restore", { method: "GET" });
  },

  /** @param {File} file - A backup. It is only checked. */
  async checkBackup(file) {
    return atlasFetch("/atlas/restore/check", {
      method: "POST",
      body: file,
      headers: { "Content-Type": "application/octet-stream" },
    });
  },

  async startRestore({ withoutMissing = false } = {}) {
    return atlasFetch("/atlas/restore/start", {
      method: "POST",
      body: JSON.stringify({ withoutMissing }),
    });
  },

  async cancelRestore() {
    return atlasFetch("/atlas/restore/cancel", { method: "POST" });
  },

  async exportBackup(options = {}) {
    return atlasFetch("/atlas/backup/export", {
      method: "POST",
      body: JSON.stringify(options),
    });
  },

  getBackupDownloadUrl(name) {
    if (!name) return null;
    return `${API_BASE}/atlas/backup/download/${encodeURIComponent(name)}`;
  },

  getOriginalUrl(slug, filename) {
    if (!slug || !filename) return null;
    return `${API_BASE}/atlas/originals/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`;
  },

  // 3-Way Model Setup Wizard
  async getSetupRecommendations() {
    return atlasFetch("/atlas/setup/recommendations", { method: "GET" });
  },

  async installLocalModel(model) {
    return atlasFetch("/atlas/setup/install-model", {
      method: "POST",
      body: JSON.stringify({ model }),
    });
  },

  async getInstallStatus(jobId) {
    return atlasFetch(
      `/atlas/setup/install-status/${encodeURIComponent(jobId)}`,
      {
        method: "GET",
      }
    );
  },

  /** The online services that wait for a yes before they get the earlier talk of this chat. */
  async earlierTalk(slug, thread, provider = null) {
    const query = provider ? `?provider=${encodeURIComponent(provider)}` : "";
    const { waiting } = await atlasFetch(
      `${earlierTalkOf(slug, thread)}${query}`
    );
    return waiting;
  },
  async sayYesToEarlierTalk(slug, thread, provider = null) {
    return atlasFetch(earlierTalkOf(slug, thread), {
      method: "POST",
      body: JSON.stringify({ provider }),
    });
  },
  async applyModelProfile(payload) {
    return atlasFetch("/atlas/setup/apply-profile", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },

  // Watched Folder & Instagram DM Cloud Relay Inbox
  async getInboxStatus() {
    return atlasFetch("/atlas/inbox/status", { method: "GET" });
  },

  async configureInbox(payload) {
    return atlasFetch("/atlas/inbox/configure", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },

  async scanInbox(payload = {}) {
    return atlasFetch("/atlas/inbox/scan", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  // Keys and logins. The answers say only whether a key is saved.
  async getKeys() {
    return atlasFetch("/atlas/keys", { method: "GET" });
  },
  async saveKey(service, key) {
    return atlasFetch(`/atlas/keys/${service}`, {
      method: "PUT",
      body: JSON.stringify({ key }),
    });
  },
  async removeKey(service) {
    return atlasFetch(`/atlas/keys/${service}`, { method: "DELETE" });
  },
  async setKeyUse(use, on) {
    return atlasFetch(`/atlas/key-uses/${use}`, {
      method: "PUT",
      body: JSON.stringify({ on }),
    });
  },
  async lockKeys() {
    return atlasFetch("/atlas/keys/lock", { method: "POST" });
  },
  async startKeysAgain() {
    return atlasFetch("/atlas/keys/start-again", { method: "POST" });
  },

  async getCloudRelayConfig() {
    return atlasFetch("/atlas/inbox/cloud-config", { method: "GET" });
  },

  async saveCloudRelayConfig(payload) {
    return atlasFetch("/atlas/inbox/cloud-config", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },

  async syncCloudInbox(payload = {}) {
    return atlasFetch("/atlas/inbox/sync-cloud", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  // Analyst Engine (cross-referencing, frequency, exhaustive extraction, breakdown)
  async reindexAnalyst(payload = {}) {
    return atlasFetch("/atlas/analyst/reindex", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async queryAnalystFrequency(payload) {
    return atlasFetch("/atlas/analyst/frequency", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },

  async extractAnalystTable(payload) {
    return atlasFetch("/atlas/analyst/extract-table", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },

  async crossReferenceAnalyst(payload) {
    return atlasFetch("/atlas/analyst/cross-reference", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },

  async breakdownAnalystSource(payload) {
    return atlasFetch("/atlas/analyst/breakdown", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    });
  },

  /** The topics of one source: { topics, state, canSuggest, known, notice }. */
  async getTopics(slug, filename) {
    return atlasFetch(topicsPath(slug, filename));
  },

  /**
   * One change by a person: { add: "budget" } or { remove: "budget" }. The server makes it to the topics as they are now, so a
   * change in another window is not lost. No reading replaces it.
   */
  async changeTopics(slug, filename, change) {
    return atlasFetch(topicsPath(slug, filename), {
      method: "PUT",
      body: JSON.stringify(change),
    });
  },

  /** Has the model on this computer propose topics. It answers before they are there. */
  async suggestTopics(slug, filename) {
    return atlasFetch(`${topicsPath(slug, filename)}/suggest`, {
      method: "POST",
    });
  },
};

export default AtlasAPI;
