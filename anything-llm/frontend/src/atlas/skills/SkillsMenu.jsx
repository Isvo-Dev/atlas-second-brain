import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { PencilSimple, Plus } from "@phosphor-icons/react";
import { isGeneralChat } from "@/atlas/chatScope.mjs";
import { findSkills, menuPosition, onTypedCommand } from "./skills.mjs";
import useSkills from "./skillStore";
import SkillEditor from "./SkillEditor";
import { keepTabInside, returnFocus } from "./focus";
import "./skills.css";

/**
 * The searchable list of ready-made and own skills, with "Create a skill".
 * @param {{current: HTMLElement}} props.anchorRef - the button the menu belongs to
 * @param {(skill: object) => void} props.onChoose - the menu is closed by then
 * @param {{box: {current: HTMLTextAreaElement}, text: string}|null} [props.typed] - a
 *   command that is being typed in the message box: focus stays there, the list follows the text
 * @param {string} [props.workspaceSlug] - none, or the normal chats, has no sources to find patterns in
 */
export default function SkillsMenu({ open, ...props }) {
  return open ? createPortal(<OpenSkills {...props} />, document.body) : null;
}

function OpenSkills({
  anchorRef,
  onClose,
  onChoose,
  workspaceSlug,
  typed = null,
}) {
  // Read while rendering, before focus moves into the menu.
  const [opener] = useState(() => document.activeElement);
  const [search, setSearch] = useState("");
  // null shows the list; { skill } shows the editor, for a new one without it.
  const [editing, setEditing] = useState(null);
  const [savedId, setSavedId] = useState(null);

  function close() {
    returnFocus(opener, anchorRef.current);
    onClose();
  }

  if (editing)
    return (
      <SkillEditor
        skill={editing.skill}
        onClose={(id = null) => {
          setSavedId(id);
          if (id !== null) setSearch("");
          setEditing(null);
        }}
      />
    );

  return (
    <SkillList
      anchorRef={anchorRef}
      typed={typed}
      search={typed ? typed.text.slice(1) : search}
      setSearch={setSearch}
      startAt={savedId}
      hasSources={
        Boolean(workspaceSlug) && !isGeneralChat({ slug: workspaceSlug })
      }
      onEdit={(skill) => setEditing({ skill })}
      onClose={close}
      onLeave={onClose}
      onChoose={(skill) => {
        close();
        onChoose(skill);
      }}
    />
  );
}

/** `onClose` gives focus back; `onLeave` is for a click somewhere else. */
function SkillList({
  anchorRef,
  typed,
  search,
  setSearch,
  startAt,
  hasSources,
  onEdit,
  onClose,
  onLeave,
  onChoose,
}) {
  const id = useId();
  const panelRef = useRef(null);
  const searchRef = useRef(null);
  const { skills, loading, error, reload } = useSkills();
  const found = findSkills(skills, search);
  const canUse = (skill) => !skill.opens || hasSources;

  const items = () => [
    ...panelRef.current.querySelectorAll(".atlas-menu-item:not(:disabled)"),
  ];

  const typedIn = typed?.box;

  useLayoutEffect(() => {
    // Beside the whole message box while a command is typed, so the text stays in view.
    const anchor =
      typedIn?.current.closest(".atlas-composer") ?? anchorRef.current;
    function place() {
      const panel = panelRef.current;
      const position = menuPosition(
        anchor.getBoundingClientRect(),
        panel.offsetWidth,
        { width: window.innerWidth, height: window.innerHeight }
      );
      for (const side of ["left", "top", "bottom", "maxHeight"])
        panel.style[side] =
          position[side] === undefined ? "auto" : `${position[side]}px`;
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchorRef, typedIn]);

  // Starts on the skill that was just saved, otherwise in the search field.
  useEffect(() => {
    const saved =
      startAt !== null &&
      panelRef.current.querySelector(`[data-skill="${startAt}"]`);
    (saved || searchRef.current)?.focus();
  }, [startAt]);

  // While a command is typed, the message box keeps the focus and its keys work
  // on the list. Captured, so that Enter does not also send the message.
  const box = typed?.box.current;
  const enter = typed && onTypedCommand(typed.text, skills.filter(canUse));
  useEffect(() => {
    if (!box) return;
    function onKeyDown(e) {
      if (e.isComposing || e.shiftKey) return;
      if (e.key === "Escape") onLeave();
      else if (e.key === "ArrowDown") items()[0]?.focus();
      else if (e.key === "Enter" && enter?.choose) onChoose(enter.choose);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    box.addEventListener("keydown", onKeyDown, true);
    return () => box.removeEventListener("keydown", onKeyDown, true);
  });

  useEffect(() => {
    function onPointerDown(e) {
      // The button toggles the menu itself.
      if (panelRef.current?.contains(e.target)) return;
      if (anchorRef.current?.contains(e.target)) return;
      if (box?.contains(e.target)) return;
      onLeave();
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [anchorRef, box, onLeave]);

  function handleKeyDown(e) {
    if (e.key === "Tab") return keepTabInside(panelRef.current, e);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return onClose();
    }
    const inSearch = document.activeElement === searchRef.current;
    if (e.key === "Enter" && inSearch) {
      e.preventDefault();
      const first = found.find(canUse);
      if (search.trim() && first) onChoose(first);
      return;
    }
    const all = items();
    // The Edit button counts as part of its row.
    const row = document.activeElement.closest(".atlas-skill-row");
    const index = all.indexOf(row?.firstChild ?? document.activeElement);
    const target = {
      ArrowDown: all[(index + 1) % all.length],
      ArrowUp:
        index === 0
          ? (searchRef.current ?? box)
          : all.at(Math.max(index, 0) - 1),
      Home: !inSearch && all[0],
      End: !inSearch && all.at(-1),
    }[e.key];
    if (!target) return;
    e.preventDefault();
    target.focus();
  }

  const groups = [
    { name: "Ready-made", skills: found.filter((skill) => !skill.own) },
    { name: "Your skills", skills: found.filter((skill) => skill.own) },
  ].filter((group) => group.skills.length > 0);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Skills"
      tabIndex={-1}
      className="atlas-menu atlas-skills-menu"
      onKeyDown={handleKeyDown}
      data-testid="atlas-skills-menu"
    >
      {typed ? (
        <p className="atlas-help atlas-skills-enter" role="status">
          {enter?.choose && `Enter chooses ${enter.choose.name}`}
          {enter?.send && `Enter sends ${typed.text}`}
          {!enter && !loading && "No skill has this command"}
        </p>
      ) : (
        <input
          ref={searchRef}
          type="search"
          className="atlas-input"
          placeholder="Search skills"
          aria-label="Search skills"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          data-testid="atlas-skills-search"
        />
      )}
      <div className="atlas-skills-list">
        {groups.map((group, n) => (
          <div
            key={group.name}
            role="group"
            aria-labelledby={`${id}-group-${n}`}
          >
            <div id={`${id}-group-${n}`} className="atlas-field-label">
              {group.name}
            </div>
            {group.skills.map((skill) => (
              <div key={skill.id} className="atlas-skill-row">
                <button
                  type="button"
                  className="atlas-menu-item"
                  disabled={!canUse(skill)}
                  onClick={() => onChoose(skill)}
                  data-skill={skill.id}
                  data-testid={`atlas-skill-${skill.id}`}
                >
                  <span>
                    <strong>{skill.name}</strong>
                    <small>
                      {canUse(skill)
                        ? skill.about
                        : "Works in a workspace, on its sources."}
                    </small>
                  </span>
                </button>
                {skill.own && (
                  <button
                    type="button"
                    className="atlas-btn atlas-btn-quiet"
                    onClick={() => onEdit(skill)}
                    aria-label={`Edit ${skill.name}`}
                    title="Edit"
                    data-testid={`atlas-skill-edit-${skill.id}`}
                  >
                    <PencilSimple size={16} />
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
        {loading && (
          <p className="atlas-help" role="status">
            Loading skills
          </p>
        )}
        {error && (
          <div className="atlas-notice" role="alert">
            {error}
            <button type="button" className="atlas-btn" onClick={reload}>
              Try again
            </button>
          </div>
        )}
        {!typed && !loading && !error && found.length === 0 && (
          <p className="atlas-help" role="status">
            No skill matches this search.
          </p>
        )}
      </div>
      <button
        type="button"
        className="atlas-menu-item atlas-skills-create"
        onClick={() => onEdit(null)}
        data-testid="atlas-skill-create"
      >
        <Plus size={16} />
        Create a skill
      </button>
    </div>
  );
}
