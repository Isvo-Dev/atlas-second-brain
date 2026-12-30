import React, { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { isMobile } from "react-device-detect";
import {
  ArrowSquareOut,
  Check,
  CircleNotch,
  MagnifyingGlass,
  Plus,
  Sparkle,
  WarningCircle,
} from "@phosphor-icons/react";
import Sidebar, { SidebarMobileHeader } from "@/components/Sidebar";
import Workspace from "@/models/workspace";
import useUser from "@/hooks/useUser";
import { PERMISSIONS, userCan } from "@/utils/permissions";
import paths from "@/utils/paths";
import AtlasAPI from "../api";
import { useAtlas } from "../AtlasContext";
import { splitWorkspaces } from "../chatScope.mjs";
import {
  aboutServices,
  addLine,
  addsLine,
  inGroups,
  isRunning,
  kindChoices,
  outcome,
  resultLine,
  searchWords,
  whatIsSaved,
  whoGetsTheWords,
} from "./findView.mjs";
import "./find.css";

export default function FindPage() {
  return (
    <div className="w-screen h-screen overflow-hidden bg-zinc-950 light:bg-slate-50 flex">
      {!isMobile ? <Sidebar /> : <SidebarMobileHeader />}
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="atlas-home atlas-settings-surface relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[10px] border border-theme-sidebar-border bg-theme-bg-primary w-full h-full overflow-hidden"
      >
        <main className="atlas-find">
          <div className="atlas-find-column">
            <h1 className="atlas-page-title">Research a topic</h1>
            <p className="atlas-help atlas-find-intro">
              Find papers, podcasts, videos and articles, add the good ones to
              your library, and ask Atlas about them.
            </p>
            <Find />
          </div>
        </main>
      </div>
    </div>
  );
}

function Find() {
  const { user } = useUser();
  const { updateConfig } = useAtlas();
  const [setup, setSetup] = useState(null);
  const [problem, setProblem] = useState(null);
  const [saving, setSaving] = useState(false);
  const maySwitch = userCan(user, PERMISSIONS.aiProvidersManage);

  async function load() {
    try {
      setSetup(await AtlasAPI.getFind());
      setProblem(null);
    } catch {
      setProblem("Atlas could not read the settings of this page.");
    }
  }
  useEffect(() => {
    load();
  }, []);

  async function turn(on) {
    setSaving(true);
    const { ok, error } = await updateConfig({ internetSearch: on });
    await load();
    if (!ok) setProblem(error);
    setSaving(false);
  }

  return (
    <>
      {problem && (
        <div className="atlas-backup-error" role="alert">
          {problem}{" "}
          <button type="button" className="atlas-btn" onClick={load}>
            Try again
          </button>
        </div>
      )}
      {setup && !setup.on && (
        <section className="atlas-card" data-testid="atlas-find-off">
          <h2 className="atlas-card-title">Internet search is off</h2>
          <p className="atlas-card-desc">
            {whoGetsTheWords(setup.services, "all")} Nothing else is sent, and
            nothing from your sources or chats. You can turn it off again here.
          </p>
          {maySwitch ? (
            <button
              type="button"
              className="atlas-btn atlas-btn-primary"
              disabled={saving}
              onClick={() => turn(true)}
              data-testid="atlas-find-turn-on"
            >
              Turn on internet search
            </button>
          ) : (
            <p className="atlas-help">Only an administrator can turn it on.</p>
          )}
        </section>
      )}
      {setup?.on && (
        <Search
          setup={setup}
          turnOff={maySwitch ? () => turn(false) : null}
          saving={saving}
        />
      )}
    </>
  );
}

function Search({ setup, turnOff, saving }) {
  const { state: arrival } = useLocation();
  const [query, setQuery] = useState(arrival?.topic ?? "");
  const [kind, setKind] = useState("all");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState(null);
  const [problem, setProblem] = useState(null);
  const [workspaces, setWorkspaces] = useState(null);
  const [slug, setSlug] = useState("");
  const { user } = useUser();
  const running = useRef(null);
  const words = searchWords(query);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => {
    Workspace.all()
      .then((all) => {
        const { workspaces: shown } = splitWorkspaces(all ?? []);
        setWorkspaces(shown);
        if (shown.some((one) => one.slug === arrival?.workspace))
          setSlug(arrival.workspace);
      })
      .catch(() => setWorkspaces([]));
  }, [arrival]);

  async function search(e) {
    e.preventDefault();
    if (busy || !words) return;
    const run = new AbortController();
    running.current = run;
    setBusy(true);
    setProblem(null);
    setFound(null);
    try {
      const kinds = kind === "all" ? [] : [kind];
      const answer = await AtlasAPI.find({ query: words, kinds }, run.signal);
      setFound({
        ...answer,
        words,
        withVideos: ["all", "video"].includes(kind),
        ended: outcome(answer, setup.services, kind),
      });
    } catch (error) {
      if (!run.signal.aborted) setProblem(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form className="atlas-find-form" onSubmit={search}>
        <label className="atlas-field-label" htmlFor="atlas-find-words">
          What do you want to know more about?
        </label>
        <div className="atlas-find-line">
          <input
            id="atlas-find-words"
            type="text"
            className="atlas-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={300}
            autoComplete="off"
            placeholder="For example: sleep and memory"
            aria-describedby="atlas-find-who"
            data-testid="atlas-find-words"
          />
          {busy ? (
            <button
              key="stop"
              type="button"
              className="atlas-btn"
              onClick={() => running.current?.abort()}
              data-testid="atlas-find-stop"
            >
              Stop
            </button>
          ) : (
            <button
              key="search"
              type="submit"
              className="atlas-btn atlas-btn-primary"
              disabled={!words}
              data-testid="atlas-find-search"
            >
              <MagnifyingGlass size={16} aria-hidden="true" />
              Search
            </button>
          )}
        </div>
        <div
          className="atlas-find-kinds"
          role="group"
          aria-label="What to search"
        >
          {kindChoices(setup.services).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={kind === id}
              className={`atlas-btn atlas-btn-subtle ${kind === id ? "is-selected" : ""}`}
              onClick={() => setKind(id)}
              data-testid={`atlas-find-kind-${id}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div id="atlas-find-who" className="atlas-help">
          {words && (
            <p className="atlas-find-exact" data-testid="atlas-find-exact">
              Search words: <strong>{words}</strong>
            </p>
          )}
          <p>
            {whoGetsTheWords(setup.services, kind)} Nothing from your sources or
            chats is sent.
          </p>
        </div>
        <details className="atlas-meta atlas-find-more">
          <summary>About these services</summary>
          <p>{aboutServices(setup.services, kind)}</p>
          {!setup.youtube && (
            <p>
              YouTube does not let programs use its search without a key. So
              Atlas shows YouTube videos that people shared on Hacker News, and
              you can add any other video by its address. With a key, Atlas
              searches YouTube itself: add the line{" "}
              <code>YOUTUBE_API_KEY=&quot;your key&quot;</code> to the file{" "}
              <code>.env</code> in the server folder of Atlas and restart Atlas.
            </p>
          )}
          {!setup.openAlex && (
            <p>
              OpenAlex, a larger search for papers, joins in once its free key
              is stored in the same file: add the line{" "}
              <code>OPENALEX_API_KEY=&quot;your key&quot;</code> to the file{" "}
              <code>.env</code> in the server folder of Atlas.
            </p>
          )}
          {turnOff && (
            <button
              type="button"
              className="atlas-find-off"
              disabled={saving}
              onClick={turnOff}
              data-testid="atlas-find-turn-off"
            >
              Turn off internet search
            </button>
          )}
        </details>
      </form>

      <div role="status">
        {busy && (
          <p className="atlas-help atlas-find-busy">
            <CircleNotch size={16} className="animate-spin" />
            Searching. This can take up to 20 seconds.
          </p>
        )}
        {found && (
          <p className="atlas-help" data-testid="atlas-find-count">
            {found.ended}
          </p>
        )}
      </div>
      {problem && (
        <div className="atlas-backup-error" role="alert">
          {problem}
        </div>
      )}
      {found?.failed.length > 0 && (
        <ul
          className="atlas-notice atlas-find-failed"
          data-testid="atlas-find-failed"
        >
          {found.failed.map(({ source, reason }) => (
            <li key={source}>
              {source}: {reason}
            </li>
          ))}
        </ul>
      )}
      {/* What was ticked before, also after the page was closed. The results show the chosen workspace themselves. */}
      {userCan(user, PERMISSIONS.documentsManage) &&
        workspaces
          ?.filter((one) => !found || one.slug !== slug)
          .map((one) => (
            <Underway key={one.slug} slug={one.slug} name={one.name} />
          ))}
      {found && (
        <Results
          key={found.words}
          found={found}
          workspaces={workspaces}
          slug={slug}
          setSlug={setSlug}
        />
      )}
    </>
  );
}

/** Follows what is being added to a workspace, for as long as something runs. */
function useAdds(slug, onAdded) {
  const [adds, setAdds] = useState([]);
  const [look, setLook] = useState(0);
  const ended = useRef(0);
  useEffect(() => {
    setAdds([]);
    ended.current = 0;
    if (!slug) return;
    let gone = false;
    let timer;
    const ask = async () => {
      let list = null;
      try {
        list = (await AtlasAPI.getResearch(slug)).adds;
      } catch {
        // Asked again below, so a short break does not end the list.
      }
      if (gone) return;
      if (list) {
        setAdds(list);
        const added = list.filter(({ state }) => state === "added").length;
        if (added > ended.current) onAdded(slug);
        ended.current = added;
      }
      if (!list || list.some(isRunning)) timer = setTimeout(ask, 1500);
    };
    ask();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [slug, look]);
  return [adds, () => setLook((n) => n + 1)];
}

/** What is being added to one workspace, or was. Nothing when there is nothing. */
function Underway({ slug, name }) {
  const { refreshWorkspaceDocsMeta } = useAtlas();
  const [adds, lookAgain] = useAdds(slug, refreshWorkspaceDocsMeta);
  if (!adds.length) return null;
  return (
    <section className="atlas-card" data-testid="atlas-find-underway">
      <Adds adds={adds} slug={slug} name={name} onChange={lookAgain} />
    </section>
  );
}

/** So many of each kind at first, so that every kind is near. */
const SHOWN_FIRST = 4;

function Results({ found, workspaces, slug, setSlug }) {
  const { user } = useUser();
  const { refreshWorkspaceDocsMeta } = useAtlas();
  const [missing, setMissing] = useState(false);
  const [ticked, setTicked] = useState([]);
  const [opened, setOpened] = useState([]);
  const [pasted, setPasted] = useState([]);
  const [problem, setProblem] = useState(null);
  const [adds, lookAgain] = useAdds(slug, refreshWorkspaceDocsMeta);
  const chooser = useRef(null);
  const mayAdd =
    userCan(user, PERMISSIONS.documentsManage) && workspaces?.length > 0;

  const results = [
    ...pasted.filter(({ url }) => !found.results.some((r) => r.url === url)),
    ...found.results,
  ];
  const groups = inGroups(results);
  if (found.withVideos && !groups.some(({ id }) => id === "video"))
    groups.push({ id: "video", label: "Videos", results: [] });
  const stateOf = (url) => adds.find((one) => one.url === url);
  const canTick = ({ url }) => {
    const add = stateOf(url);
    return !add || ["failed", "stopped"].includes(add.state);
  };
  const chosen = results.filter(
    (result) => ticked.includes(result.url) && canTick(result)
  );
  const tick = (url, on) =>
    setTicked((all) =>
      [...all.filter((one) => one !== url), on && url].filter(Boolean)
    );

  async function add() {
    if (!slug) {
      setMissing(true);
      chooser.current?.focus();
      return;
    }
    setProblem(null);
    try {
      await AtlasAPI.addResearch(
        slug,
        chosen.map(({ url }) => url)
      );
      setTicked([]);
      lookAgain();
    } catch (error) {
      setProblem(error.message);
    }
  }

  return (
    <>
      {results.length > 1 && <Overview found={found} />}
      {workspaces?.length === 0 && (
        <p className="atlas-help">
          Make a workspace first. Then you can add what you find to its library.
        </p>
      )}
      <div data-testid="atlas-find-results" className="atlas-find-groups">
        {groups.map(({ id, label, results }) => (
          <section key={id} aria-labelledby={`atlas-find-group-${id}`}>
            <h2 id={`atlas-find-group-${id}`} className="atlas-find-group">
              {label}{" "}
              {results.length > 0 && (
                <span className="atlas-meta">{results.length}</span>
              )}
            </h2>
            <p className="atlas-meta atlas-find-saves">{whatIsSaved(id)}</p>
            <ol className="atlas-find-results">
              {(opened.includes(id)
                ? results
                : results.slice(0, SHOWN_FIRST)
              ).map((result) => (
                <Result
                  key={result.url}
                  result={result}
                  tickable={mayAdd && canTick(result)}
                  ticked={ticked.includes(result.url)}
                  onTick={(on) => tick(result.url, on)}
                  add={stateOf(result.url)}
                />
              ))}
            </ol>
            {results.length > SHOWN_FIRST && !opened.includes(id) && (
              <button
                type="button"
                className="atlas-btn atlas-btn-subtle atlas-find-rest"
                onClick={() => setOpened((all) => [...all, id])}
                data-testid={`atlas-find-rest-${id}`}
              >
                Show {results.length - SHOWN_FIRST} more
              </button>
            )}
            {id === "video" && (
              <MoreVideos
                address={found.youtubeSearch}
                onFound={(result) => {
                  setPasted((all) => [
                    result,
                    ...all.filter(({ url }) => url !== result.url),
                  ]);
                  tick(result.url, true);
                }}
              />
            )}
          </section>
        ))}
      </div>
      {mayAdd && (
        <div className="atlas-find-bar" data-testid="atlas-find-bar">
          {adds.length > 0 && (
            <Adds
              adds={adds}
              slug={slug}
              name={workspaces.find((one) => one.slug === slug)?.name}
              onChange={lookAgain}
            />
          )}
          {problem && (
            <p className="atlas-backup-error" role="alert">
              {problem}
            </p>
          )}
          <div className="atlas-find-barline">
            <span className="atlas-help" role="status">
              {chosen.length
                ? `${chosen.length} chosen`
                : "Tick what you want to keep"}
            </span>
            <select
              ref={chooser}
              className="atlas-input"
              value={slug}
              aria-label="Workspace whose library gets them"
              aria-invalid={missing}
              aria-describedby={missing ? "atlas-find-missing" : undefined}
              onChange={(e) => {
                setSlug(e.target.value);
                setMissing(false);
              }}
              data-testid="atlas-find-workspace"
            >
              <option value="" disabled>
                Choose a workspace
              </option>
              {workspaces.map((one) => (
                <option key={one.slug} value={one.slug}>
                  {one.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="atlas-btn atlas-btn-primary"
              disabled={!chosen.length}
              onClick={add}
              data-testid="atlas-find-add"
            >
              <Plus size={14} weight="bold" aria-hidden="true" />
              Add to library
            </button>
          </div>
          {missing && (
            <p id="atlas-find-missing" className="atlas-help" role="alert">
              Choose a workspace first.
            </p>
          )}
        </div>
      )}
    </>
  );
}

function Result({ result, tickable, ticked, onTick, add }) {
  const id = useId();
  return (
    <li className={`atlas-card atlas-find-result ${ticked ? "is-ticked" : ""}`}>
      <input
        type="checkbox"
        checked={tickable && ticked}
        disabled={!tickable}
        onChange={(e) => onTick(e.target.checked)}
        aria-labelledby={id}
        data-testid="atlas-find-tick"
      />
      <div>
        <h3 id={id} className="atlas-find-title">
          <a href={result.url} target="_blank" rel="noopener noreferrer">
            {result.title}
            <ArrowSquareOut size={14} aria-label="opens in a new tab" />
          </a>
        </h3>
        <p className="atlas-meta">{resultLine(result)}</p>
        {result.extract && (
          <p className="atlas-find-extract">{result.extract}</p>
        )}
        {add && (
          <p className="atlas-help atlas-find-state" data-state={add.state}>
            <StateIcon state={add.state} /> {addLine(add)}
          </p>
        )}
      </div>
    </li>
  );
}

function StateIcon({ state }) {
  if (["added", "already"].includes(state))
    return <Check size={14} weight="bold" aria-hidden="true" />;
  if (state === "working")
    return (
      <CircleNotch size={14} className="animate-spin" aria-hidden="true" />
    );
  if (state === "failed")
    return <WarningCircle size={14} weight="bold" aria-hidden="true" />;
  return null;
}

/** YouTube has more than Atlas can search, so a person can look there and bring the address back. */
function MoreVideos({ address, onFound }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  async function look(e) {
    e.preventDefault();
    if (busy || !typed.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      onFound((await AtlasAPI.findVideo(typed.trim())).result);
      setTyped("");
    } catch (error) {
      setProblem(error.message);
    }
    setBusy(false);
  }
  return (
    <form className="atlas-find-videos" onSubmit={look}>
      <a
        href={address}
        target="_blank"
        rel="noopener noreferrer"
        className="atlas-btn"
        data-testid="atlas-find-youtube"
      >
        See more on YouTube
        <ArrowSquareOut size={14} aria-label="opens in a new tab" />
      </a>
      <input
        type="text"
        className="atlas-input"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        placeholder="Paste the address of a YouTube video"
        aria-label="Address of a YouTube video"
        autoComplete="off"
        data-testid="atlas-find-paste"
      />
      <button
        type="submit"
        className="atlas-btn"
        disabled={busy || !typed.trim()}
        data-testid="atlas-find-paste-add"
      >
        {busy ? "Looking" : "Put in the list"}
      </button>
      {problem && (
        <p className="atlas-help" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** What is being added, one line each. */
function Adds({ adds, slug, name, onChange }) {
  const usable = adds.some(({ state }) => /^(added|already)$/.test(state));
  const busy = adds.some((add) => isRunning(add) || add.state === "failed");
  return (
    <div className="atlas-find-adds" data-testid="atlas-find-adds">
      <div className="atlas-find-addshead">
        <strong role="status">
          {name}: {addsLine(adds)}
        </strong>
        {usable && (
          <Link
            to={paths.workspace.chat(slug)}
            className="atlas-btn atlas-btn-primary"
            data-testid="atlas-find-ask"
          >
            Ask about them
          </Link>
        )}
      </div>
      {/* Open while something runs or went wrong, small when all is well. */}
      <details key={busy} open={busy}>
        <summary className="atlas-meta">Details</summary>
        <ul>
          {adds.map((add) => (
            <li
              key={add.id}
              data-testid="atlas-find-adding"
              data-state={add.state}
            >
              <span className="atlas-find-addname">
                <StateIcon state={add.state} /> {add.title}
              </span>
              <span className="atlas-meta">{addLine(add)}</span>
              {add.state === "working" && add.progress > 0 && (
                <progress aria-label="Progress" value={add.progress} />
              )}
              {(!isRunning(add) ||
                add.state === "waiting" ||
                add.kind === "podcast") && (
                <button
                  type="button"
                  className="atlas-find-off"
                  aria-label={`${isRunning(add) ? "Stop" : "Hide"}: ${add.title}`}
                  onClick={() =>
                    AtlasAPI.stopResearch(slug, add.id)
                      .catch(() => {})
                      .then(onChange)
                  }
                >
                  {isRunning(add) ? "Stop" : "Hide"}
                </button>
              )}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/** A few sentences about the results, each with the words it rests on. */
function Overview({ found }) {
  const [state, setState] = useState(null);
  const running = useRef(null);
  useEffect(() => () => running.current?.abort(), []);
  async function make() {
    const run = new AbortController();
    running.current = run;
    setState("busy");
    try {
      const { points } = await AtlasAPI.findOverview(
        { query: found.words, urls: found.results.map(({ url }) => url) },
        run.signal
      );
      setState({ points });
    } catch (error) {
      if (!run.signal.aborted) setState({ error: error.message });
    }
  }
  const titleOf = (url) => found.results.find((one) => one.url === url)?.title;
  if (!state || state === "busy")
    return (
      <div>
        <button
          type="button"
          className="atlas-btn"
          disabled={state === "busy"}
          onClick={make}
          data-testid="atlas-find-overview-make"
        >
          {state === "busy" ? (
            <CircleNotch
              size={14}
              className="animate-spin"
              aria-hidden="true"
            />
          ) : (
            <Sparkle size={14} aria-hidden="true" />
          )}
          {state === "busy"
            ? "Reading the results"
            : "Sum up what these results say"}
        </button>
      </div>
    );
  return (
    <section className="atlas-card" data-testid="atlas-find-overview">
      <h2 className="atlas-card-title">What the results say</h2>
      {state.error ? (
        <p className="atlas-help" role="alert">
          {state.error}{" "}
          <button type="button" className="atlas-find-off" onClick={make}>
            Try again
          </button>
        </p>
      ) : (
        <>
          <ul className="atlas-find-points">
            {state.points.map(({ text, quote, url }) => (
              <li key={text}>
                {text}
                <span className="atlas-meta">
                  “{quote}”{" "}
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    {titleOf(url)}
                  </a>
                </span>
              </li>
            ))}
          </ul>
          <p className="atlas-meta">
            Made on this computer from the short texts below, not from the whole
            sources. Add them to your library to ask about the details.
          </p>
        </>
      )}
    </section>
  );
}
