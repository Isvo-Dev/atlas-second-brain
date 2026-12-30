import { Fragment, useEffect, useState } from "react";
import { decode as HTMLDecode } from "he";
import truncate from "truncate";
import Modal, { ModalHeader, ModalBody } from "@/components/lib/Modal";
import {
  FileText,
  Info,
  ArrowSquareOut,
  ArrowUpRight,
  BookmarkSimple,
  FilmStrip,
  GithubLogo,
  YoutubeLogo,
  LinkSimple,
  GitlabLogo,
  GitBranch,
  Microphone,
} from "@phosphor-icons/react";
import GmailLogo from "@/pages/Admin/Agents/GMailSkillPanel/gmail.png";
import GoogleCalendarLogo from "@/pages/Admin/Agents/GoogleCalendarSkillPanel/google-calendar.png";
import OutlookLogo from "@/pages/Admin/Agents/OutlookSkillPanel/outlook.png";
import { toPercentString } from "@/utils/numbers";
import { useTranslation } from "react-i18next";
import { useAtlas } from "@/atlas/AtlasContext";
import { extractCitationTarget } from "@/atlas/citationJump";
import {
  MAX_CITATIONS,
  citationText,
  mergeCitations,
} from "@/atlas/citationLabel.mjs";
import { clock } from "@/atlas/podcast/podcastText.mjs";
import { reelTitle } from "@/atlas/visuals/reelTopics.mjs";
import { prettyTitle } from "@/atlas/visuals/utils";
import "@/atlas/chat.css";

/** The title a source has everywhere in a chat. */
function sourceTitle(doc) {
  const title = doc.docType === "video" ? reelTitle(doc) : doc.title;
  return prettyTitle(title, doc.originalFilename || doc.filename);
}

const CIRCLE_ICONS = {
  file: FileText,
  link: LinkSimple,
  youtube: YoutubeLogo,
  github: GithubLogo,
  gitlab: GitlabLogo,
  gitea: GitBranch,
  confluence: LinkSimple,
  drupalwiki: FileText,
  obsidian: FileText,
  paperlessNgx: FileText,
};

const CIRCLE_IMAGES = {
  gmailThread: GmailLogo,
  gmailAttachment: GmailLogo,
  googleCalendar: GoogleCalendarLogo,
  outlookThread: OutlookLogo,
  outlookAttachment: OutlookLogo,
};

/**
 * Returns the custom image for a given type, or null if no custom image is available.
 * @param {string} type
 * @returns {string|null}
 */
export function getCustomImage(type) {
  return CIRCLE_IMAGES[type] ?? null;
}

/**
 * Renders a circle with a source type icon inside, or a favicon if URL is provided.
 * @param {"file"|"link"|"youtube"|"github"|"gitlab"|"gitea"|"confluence"|"drupalwiki"|"obsidian"|"paperlessNgx"} props.type
 * @param {number} [props.size] - Circle diameter in px
 * @param {number} [props.iconSize] - Icon size in px
 * @param {string} [props.url] - Optional URL to fetch favicon from
 * @param {string} [props.customImage] - Optional custom image to display
 */
export function SourceTypeCircle({
  type = "file",
  size = 22,
  iconSize = 12,
  url: _url = null,
  customImage = null,
}) {
  const Icon = CIRCLE_ICONS[type] || CIRCLE_ICONS.file;

  return (
    <div
      className={`${customImage ? "bg-transparent border-none" : "bg-zinc-800 border border-zinc-700 light:bg-slate-100 light:border-slate-300 rounded-full"} flex items-center justify-center overflow-hidden`}
      style={{ width: size, height: size }}
    >
      {customImage ? (
        <img
          src={customImage}
          alt={type}
          style={{ width: size, height: size }}
          className="object-contain bg-transparent"
        />
      ) : (
        <Icon
          size={iconSize}
          weight="bold"
          className="text-zinc-200 light:text-slate-700"
        />
      )}
    </div>
  );
}

export function combineLikeSources(sources) {
  const combined = {};
  sources.forEach((source) => {
    const { id, title, text, chunkSource = "", score = null } = source;
    const { pages, moment, passage, webAddress } = source;
    // In a normal chat two workspaces can have a source with the same title.
    const { workspace } = source;
    const key = `${workspace?.slug ?? ""}/${title}`;
    if (combined.hasOwnProperty(key)) {
      combined[key].chunks.push({
        id,
        text,
        chunkSource,
        score,
        pages,
        moment,
        passage,
        webAddress,
      });
      combined[key].references += 1;
    } else {
      combined[key] = {
        title,
        ...(workspace ? { workspace } : {}),
        chunks: [
          { id, text, chunkSource, score, pages, moment, passage, webAddress },
        ],
        references: 1,
      };
    }
  });
  return Object.values(combined);
}

/**
 * The documents of the workspaces behind an answer, by slug. In a normal chat a
 * source says which workspace it is from, and that list is read here.
 */
export function useCitedDocs(sources, workspaceSlug) {
  const { docsMetaBySlug, refreshWorkspaceDocsMeta } = useAtlas();
  const others = [
    ...new Set(sources.map(({ workspace }) => workspace?.slug).filter(Boolean)),
  ].join(" ");
  useEffect(() => {
    for (const slug of others.split(" ").filter(Boolean))
      if (!docsMetaBySlug[slug]) refreshWorkspaceDocsMeta(slug);
  }, [others, refreshWorkspaceDocsMeta]);
  return (source) =>
    docsMetaBySlug[source.workspace?.slug ?? workspaceSlug]?.documents || [];
}

/**
 * The files behind an answer, each once, with its title and reader target.
 * @param {object[]} sources
 * @param {(source: object) => object[]} docsOf - the documents of its workspace
 */
export function citedSources(sources, docsOf) {
  return mergeCitations(
    combineLikeSources(sources).map((source) => {
      const target = extractCitationTarget(source, docsOf(source));
      const title = target.doc ? sourceTitle(target.doc) : target.displayName;
      return { source, target, title };
    })
  ).filter(({ target }) => !!target.filename);
}

export default function Citations({ sources = [], workspaceSlug = null }) {
  const { openPdfPage } = useAtlas();
  const docsOf = useCitedDocs(sources, workspaceSlug);
  const [showAll, setShowAll] = useState(false);
  if (sources.length === 0 || !workspaceSlug) return null;

  const cited = citedSources(sources, docsOf);
  const visible = showAll ? cited : cited.slice(0, MAX_CITATIONS);

  return (
    <div className="atlas-citation-row atlas-answer-sources">
      {visible.map(({ source, target, title }) => {
        const { workspace } = source;
        const { page, name } = citationText({ ...target, title, workspace });
        const lower = target.filename.toLowerCase();
        const isNote = lower.startsWith("note-") || lower.endsWith(".md");
        const isReel =
          /\.(mp4|webm|mov)$/i.test(lower) || lower.includes("reel");
        const kindClass = isReel ? "is-reel" : isNote ? "is-note" : "";
        const KindIcon = isReel
          ? FilmStrip
          : isNote
            ? BookmarkSimple
            : /\.(mp3|m4a|wav)$/.test(lower)
              ? Microphone
              : FileText;
        return (
          <button
            key={`${workspace?.slug ?? ""}/${target.filename}`}
            type="button"
            onClick={() =>
              openPdfPage(
                workspace?.slug ?? workspaceSlug,
                target.filename,
                target.pageNumber,
                { second: target.moment, passage: target.passage }
              )
            }
            className={`atlas-citation-chip ${kindClass}`}
            title={name}
            aria-label={name}
            data-testid="atlas-citation-jump-chip"
          >
            <KindIcon size={12} weight="bold" style={{ flexShrink: 0 }} />
            <span className="atlas-citation-chip-title" dir="auto">
              {title}
            </span>
            {page && <span className="atlas-citation-chip-page">{page}</span>}
            {workspace && (
              <span
                className="atlas-citation-chip-workspace"
                dir="auto"
                data-testid="atlas-citation-workspace"
              >
                {workspace.name}
              </span>
            )}
            <ArrowUpRight
              size={11}
              weight="bold"
              className="atlas-citation-chip-arrow"
              aria-hidden="true"
            />
          </button>
        );
      })}
      {cited.length > MAX_CITATIONS && (
        <button
          type="button"
          className="atlas-btn atlas-btn-quiet"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
          data-testid="atlas-citation-show-all"
        >
          {showAll ? "Show fewer" : `Show all (${cited.length})`}
        </button>
      )}
    </div>
  );
}

export function omitChunkHeader(text) {
  if (!text.includes("<document_metadata>")) return text;
  return text.split("</document_metadata>")[1].trim();
}

export function CitationDetailModal({
  source,
  workspaceSlug: openSlug = null,
  onClose,
}) {
  const workspaceSlug = source.workspace?.slug ?? openSlug;
  const { references, title, chunks } = source;
  const { isUrl, text: webpageUrl, href: linkTo } = parseChunkSource(source);
  const { openPdfPage, docsMetaBySlug } = useAtlas();
  const { t } = useTranslation();
  const docsMeta = workspaceSlug
    ? docsMetaBySlug[workspaceSlug]?.documents || []
    : [];
  const jumpTarget = workspaceSlug
    ? extractCitationTarget(source, docsMeta)
    : null;

  return (
    <Modal isOpen={!!source} onClose={onClose} size="lg">
      <ModalHeader
        title={
          isUrl ? (
            <a
              href={linkTo}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-x-1 max-w-full overflow-hidden hover:underline hover:text-blue-300 light:hover:text-blue-600"
            >
              <span className="truncate" title={webpageUrl}>
                {truncate(webpageUrl, 45)}
              </span>
              <ArrowSquareOut className="flex-shrink-0" />
            </a>
          ) : (
            truncate(title, 45)
          )
        }
        subtitle={
          [
            source.workspace && `From ${source.workspace.name}.`,
            references > 1 && `Referenced ${references} times.`,
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onClose={onClose}
      />
      <ModalBody>
        {workspaceSlug && jumpTarget?.filename && (
          <div style={{ marginBottom: "10px" }}>
            <button
              type="button"
              className="atlas-btn atlas-btn-subtle"
              onClick={() => {
                openPdfPage(
                  workspaceSlug,
                  jumpTarget.filename,
                  jumpTarget.pageNumber,
                  { second: jumpTarget.moment, passage: jumpTarget.passage }
                );
                onClose?.();
              }}
            >
              <FileText size={13} weight="bold" />
              {jumpTarget.moment !== null
                ? `Open original at ${clock(jumpTarget.moment)}`
                : jumpTarget.hasExplicitPage
                  ? `Open original at page ${jumpTarget.pageNumber}`
                  : "Open original"}
            </button>
          </div>
        )}
        {chunks.map(({ text, score }, idx) => (
          <Fragment key={idx}>
            <div className="text-zinc-100 light:text-slate-900">
              <div className="flex flex-col w-full justify-start gap-y-1">
                <p className="text-zinc-100 light:text-slate-900 whitespace-pre-line">
                  {HTMLDecode(omitChunkHeader(text))}
                </p>

                {!!score && (
                  <div className="w-full flex items-center text-xs text-zinc-400 light:text-slate-500 gap-x-2 cursor-default">
                    <div
                      data-tooltip-id="similarity-score"
                      data-tooltip-content={`This is the semantic similarity score of this chunk of text compared to your query calculated by the vector database.`}
                      className="flex items-center gap-x-1"
                    >
                      <Info size={14} />
                      <p>
                        {toPercentString(score)}{" "}
                        {t("chat_window.similarity_match")}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
            {idx !== chunks.length - 1 && (
              <hr className="border-zinc-800 light:border-slate-200" />
            )}
          </Fragment>
        ))}
      </ModalBody>
    </Modal>
  );
}

const supportedSources = [
  "link://",
  "confluence://",
  "github://",
  "gitlab://",
  "gitea://",
  "drupalwiki://",
  "youtube://",
  "obsidian://",
  "paperless-ngx://",
  "gmail-thread://",
  "gmail-attachment://",
  "google-calendar://",
  "outlook-thread://",
  "outlook-attachment://",
];

/**
 * Parses the chunk source to get the correct title and/or display text for citations
 * which contain valid outbound links that can be clicked by the
 * user when viewing a citation. Optionally allows various icons
 * to show distinct types of sources.
 * @param {{title: string, chunks: {text: string, chunkSource: string}[]}} options
 * @returns {{isUrl: boolean, text: string, href: string, icon: string}}
 */
export function parseChunkSource({ title = "", chunks = [] }) {
  const nullResponse = {
    isUrl: false,
    text: null,
    href: null,
    icon: "file",
  };

  if (
    !chunks.length ||
    !supportedSources.some((source) =>
      chunks[0].chunkSource?.startsWith(source)
    )
  ) {
    // A PDF added by link: the server knows its address, the passage does not.
    const address = chunks[0]?.webAddress;
    if (!/^https?:\/\//i.test(address || "") || !URL.canParse(address))
      return nullResponse;
    const { host, pathname } = new URL(address);
    return {
      isUrl: true,
      text: host + pathname,
      href: address,
      icon: "link",
    };
  }

  try {
    const sourceID = supportedSources.find((source) =>
      chunks[0].chunkSource?.startsWith(source)
    );
    let url, text, icon;

    // Try to parse the URL from the chunk source
    // If it fails, we'll use the title as the text and the link icon
    // but the document will not be linkable
    try {
      url = new URL(chunks[0].chunkSource.split(sourceID)[1]);
    } catch {}

    switch (sourceID) {
      case "link://":
        text = url.host + url.pathname;
        icon = "link";
        break;

      case "youtube://":
        text = title;
        icon = "youtube";
        break;

      case "github://":
        text = title;
        icon = "github";
        break;

      case "gitlab://":
        text = title;
        icon = "gitlab";
        break;

      case "gitea://":
        text = title;
        icon = "gitea";
        break;

      case "confluence://":
        text = title;
        icon = "confluence";
        break;

      case "drupalwiki://":
        text = title;
        icon = "drupalwiki";
        break;

      case "obsidian://":
        text = title;
        icon = "obsidian";
        break;

      case "paperless-ngx://":
        text = title;
        icon = "paperlessNgx";
        break;

      case "gmail-thread://":
        text = title;
        icon = "gmailThread";
        break;
      case "gmail-attachment://":
        text = title;
        icon = "gmailAttachment";
        break;

      case "google-calendar://":
        text = title;
        icon = "googleCalendar";
        break;

      case "outlook-thread://":
        text = title;
        icon = "outlookThread";
        break;

      case "outlook-attachment://":
        text = title;
        icon = "outlookAttachment";
        break;

      default:
        text = url.host + url.pathname;
        icon = "link";
        break;
    }

    return {
      isUrl: !!url,
      href: url?.toString() ?? "#",
      text,
      icon,
    };
  } catch (err) {
    console.warn(`Unsupported source identifier ${chunks[0].chunkSource}`, err);
  }
  return nullResponse;
}
