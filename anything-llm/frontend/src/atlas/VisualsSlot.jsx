import React, {
  Component,
  Suspense,
  lazy,
  useContext,
  useEffect,
  useRef,
} from "react";
import { CircleNotch, Warning } from "@phosphor-icons/react";
import { useMatch, useNavigate } from "react-router-dom";
import paths from "@/utils/paths";
import { AuthContext } from "@/AuthContext";
import { useAtlas } from "./AtlasContext";
import { askAbout } from "./recentSources.mjs";
import { ASK_SOURCE_EVENT } from "./events";
import { sourceRequest, toAttachment } from "./askedSource.mjs";
import { savePendingMessage } from "./pendingMessage.mjs";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import { forgetLastCheck } from "./sourceCheck/useSourceCheck";

const LazyAtlasPdfDrawer = lazy(() =>
  import("./visuals/index.js").then((mod) => ({ default: mod.AtlasPdfDrawer }))
);

const LazyAtlasVisualShelf = lazy(() =>
  import("./visuals/index.js").then((mod) => ({
    default: mod.AtlasVisualShelf,
  }))
);

const LazyAtlasMindmap3D = lazy(() =>
  import("./visuals/index.js").then((mod) => ({ default: mod.AtlasMindmap3D }))
);

// meetings
const LazyMeetings = lazy(() => import("./meetings/MeetingsView"));

class AtlasVisualErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || "Something went wrong while opening it.",
    };
  }

  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: "" });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            height: "100%",
            padding: "24px",
            textAlign: "center",
            color: "var(--atlas-ink-muted)",
            background: "var(--atlas-canvas)",
          }}
        >
          <Warning
            size={24}
            style={{ color: "var(--atlas-amber)", marginBottom: "8px" }}
          />
          <div
            style={{
              fontSize: "var(--atlas-text-control)",
              fontWeight: 500,
              color: "var(--atlas-ink)",
            }}
          >
            {this.props.label} could not be opened
          </div>
          <div
            style={{
              fontSize: "var(--atlas-text-label)",
              marginTop: "4px",
              maxWidth: "420px",
            }}
          >
            {this.state.message}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function SlotLoader({ label }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "8px",
        height: "100%",
        width: "100%",
        color: "var(--atlas-ink-muted)",
        background: "var(--atlas-canvas)",
        fontSize: "var(--atlas-text-label)",
      }}
    >
      <CircleNotch
        size={16}
        className="animate-spin"
        style={{ color: "var(--atlas-indigo)" }}
      />
      <span>Loading {label}...</span>
    </div>
  );
}

/** The reader and the panel beside the chat close when the workspace, the chat or the person changes. */
function useCloseOnMove(slug, threadSlug) {
  const { closeArtifact, closePdfDrawer } = useAtlas();
  const user = useContext(AuthContext)?.store?.user;
  const place = JSON.stringify([user?.id, slug, threadSlug]);
  const before = useRef(place);
  useEffect(() => {
    if (before.current === place) return;
    before.current = place;
    closeArtifact();
    closePdfDrawer();
    forgetLastCheck();
  }, [place, closeArtifact, closePdfDrawer]);
}

export function GlobalAtlasPdfDrawer() {
  const { pdfDrawer, openPdfPage, closePdfDrawer, setWorkspaceView } =
    useAtlas();
  const navigate = useNavigate();
  const chat = useMatch("/workspace/:slug");
  const thread = useMatch("/workspace/:slug/t/:threadSlug");
  const { slug, threadSlug } = (chat || thread)?.params ?? {};
  useCloseOnMove(slug, threadSlug);
  if (!pdfDrawer?.open) return null;

  const { workspaceSlug } = pdfDrawer;

  // digest: a question to one source opens a new chat, which sends it.
  async function askOnly({ question, ...doc }) {
    const { thread } = await Workspace.threads.new(workspaceSlug);
    if (!thread) return showToast("Atlas did not answer. Try again.", "error");
    savePendingMessage(
      () => window.sessionStorage,
      { workspace: workspaceSlug, thread: thread.slug },
      {
        message: question,
        attachments: [toAttachment(sourceRequest(doc, workspaceSlug))],
      }
    );
    closePdfDrawer();
    setWorkspaceView("chat");
    navigate(paths.workspace.thread(workspaceSlug, thread.slug));
  }

  function handleAsk(doc) {
    if (doc.question) return askOnly(doc);
    closePdfDrawer();
    setWorkspaceView("chat");
    askAbout(
      { ...doc, workspace: workspaceSlug },
      {
        openSlug: slug ?? null,
        storage: () => window.sessionStorage,
        goTo: (slug) => navigate(paths.workspace.chat(slug)),
        place: (source) =>
          window.dispatchEvent(
            new CustomEvent(ASK_SOURCE_EVENT, { detail: { source } })
          ),
      }
    );
  }

  return (
    <AtlasVisualErrorBoundary
      label="The reader"
      resetKey={`${workspaceSlug}:${pdfDrawer.at?.docId ?? pdfDrawer.filename}:${pdfDrawer.initialPage}`}
    >
      <Suspense fallback={null}>
        <LazyAtlasPdfDrawer
          open={pdfDrawer.open}
          workspaceSlug={workspaceSlug}
          filename={pdfDrawer.filename}
          initialPage={pdfDrawer.initialPage}
          at={pdfDrawer.at}
          onOpen={openPdfPage}
          onClose={closePdfDrawer}
          onAsk={handleAsk}
        />
      </Suspense>
    </AtlasVisualErrorBoundary>
  );
}

export function AtlasVisualShelfSlot({
  workspaceSlug,
  onOpenDocument,
  onAskDocument,
}) {
  return (
    <AtlasVisualErrorBoundary label="The Shelf" resetKey={workspaceSlug}>
      <Suspense fallback={<SlotLoader label="the Shelf" />}>
        <LazyAtlasVisualShelf
          workspaceSlug={workspaceSlug}
          onOpenDocument={onOpenDocument}
          onAskDocument={onAskDocument}
        />
      </Suspense>
    </AtlasVisualErrorBoundary>
  );
}

export function AtlasMindmap3DSlot({
  workspaceSlug,
  onOpenDocument,
  onAskDocument,
}) {
  return (
    <AtlasVisualErrorBoundary label="The Map" resetKey={workspaceSlug}>
      <Suspense fallback={<SlotLoader label="the Map" />}>
        <LazyAtlasMindmap3D
          workspaceSlug={workspaceSlug}
          onOpenDocument={onOpenDocument}
          onAskDocument={onAskDocument}
        />
      </Suspense>
    </AtlasVisualErrorBoundary>
  );
}

// meetings
export function MeetingsSlot({ workspace }) {
  return (
    <AtlasVisualErrorBoundary label="Meetings" resetKey={workspace.slug}>
      <Suspense fallback={<SlotLoader label="the meetings" />}>
        <LazyMeetings workspace={workspace} />
      </Suspense>
    </AtlasVisualErrorBoundary>
  );
}
