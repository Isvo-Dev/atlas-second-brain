import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import AtlasAPI from "./api";

const WORKING = ["receiving", "checking", "preparing"];
const BLOCKED = ["checked", "ready", "asking", "unreadable"];
const WAITS = ["ready", "asking"];
const STEPS = {
  safety: "Making a backup of the present state...",
  unpack: "Unpacking the backup beside your data...",
  database: "Bringing its database up to date...",
};

const amount = (count, one, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
const contents = ({ workspaces, sources, chats }) =>
  `${amount(workspaces, "workspace")}, ${amount(sources, "source")} and ${amount(chats, "question")} in chats`;
const day = (date) =>
  Number.isNaN(Date.parse(date))
    ? "an unknown date"
    : new Date(date).toLocaleString([], {
        dateStyle: "long",
        timeStyle: "short",
      });

/** What a person must know about getting in again. Old sign-ins end. */
function signInChange({ now, after }) {
  if (now === "users" && after === "users")
    return "Afterwards everybody signs in again. Today's administrators keep the user name and password they have now. Everybody else needs those from the day of the backup, so a password that was changed since then is the old one again.";
  if (after === "users")
    return "Afterwards everybody signs in with the user name and password from the day of the backup.";
  if (now === "users" && after === "none")
    return "Nobody has to sign in after the restore. The backup is from a time without users, so everybody who can open this Atlas sees everything in it.";
  if (now === "users")
    return "The users go away. Everybody signs in with the one password that this Atlas had before there were users.";
  if (after === "password")
    return "Afterwards everybody signs in again, with the password that this Atlas has now.";
  return null;
}

const USER_CHANGES = {
  administrators: "Administrators now, and also after the restore",
  suspended:
    "Suspended after the restore, because they are removed or suspended here",
  fewer: "Do not get back rights that they no longer have",
  access: "Do not get back access to a workspace that was taken away from them",
  noRole:
    "Suspended after the restore, because no role in the backup allows as little as theirs does now",
  closed:
    "Workspaces that no longer exist here come back without their members. Only administrators and others who may see every workspace can open them, until somebody gets access again",
  renamed: "Get this new name, because an administrator has the old one",
};

/** What the restore changes for users. */
function Users({ names }) {
  const kinds = Object.keys(USER_CHANGES).filter(
    (kind) => names?.[kind]?.length > 0
  );
  if (!kinds.length) return null;
  return (
    <ul className="atlas-set-list" data-testid="atlas-restore-users">
      {kinds.map((kind) => (
        <li key={kind}>
          {USER_CHANGES[kind]}: {names[kind].join(", ")}.
        </li>
      ))}
    </ul>
  );
}

function Checked({ found, onRestore, onCancel }) {
  const { workspaces, sourcesWithoutText, chatFilesMissing, present } = found;
  const signIn = signInChange(found.signIn);
  const [withoutMissing, setWithoutMissing] = useState(false);
  return (
    <>
      <div className="atlas-card-desc" data-testid="atlas-restore-found">
        <strong>
          {found.markedIncomplete
            ? "This backup is not complete."
            : "This backup is complete and not damaged."}
        </strong>{" "}
        {found.markedIncomplete &&
          "Some text was already missing when it was made. If you have a complete backup, use that one. "}
        It is from {day(found.date)} and holds{" "}
        {contents({ ...found, workspaces: workspaces.length })}.
        {workspaces.length > 0 && (
          <ul className="atlas-set-list">
            {workspaces.map((name, index) => (
              <li key={index}>{name}</li>
            ))}
          </ul>
        )}
      </div>
      {sourcesWithoutText > 0 && (
        <p className="atlas-card-desc">
          The saved text of {amount(sourcesWithoutText, "source")} is not in it.
          Afterwards, “Make all sources searchable” brings back what it can and
          names each source that you have to add again.
        </p>
      )}
      {chatFilesMissing > 0 && (
        <p className="atlas-card-desc" data-testid="atlas-restore-chat-files">
          {chatFilesMissing === 1
            ? "1 file that was dropped into one chat is not in it. That chat comes back, but it can read the file only if it is still on this computer."
            : `${chatFilesMissing} files that were dropped into one chat are not in it. Those chats come back, but they can read the files only if they are still on this computer.`}
        </p>
      )}
      <p className="atlas-card-desc">
        A backup does not contain files, pictures and speech that Atlas made.
        The restored chats show them only if they are still on this computer.
        Those of the present chats stay with the replaced files. The links that
        Atlas found between sources are not in it either. Atlas finds them
        again, and your own links come back. Before an online model gets an
        earlier talk, Atlas asks you again.
      </p>
      <div className="atlas-card-desc" data-testid="atlas-restore-replaces">
        <strong>It will replace everything that is in Atlas now:</strong>{" "}
        {contents(present)}. Users and scheduled tasks also become as they were
        on that day. An API key works afterwards only if it still exists here
        now, unchanged. Model settings stay as they are now. Nothing starts or
        opens by itself afterwards: scheduled jobs, updates of web sources,
        followed feeds, outside access, automatic memories, connected phones,
        invites, Telegram and the phone relay are off.
      </div>
      {signIn && (
        <p className="atlas-card-desc" data-testid="atlas-restore-sign-in">
          <strong>{signIn}</strong>
        </p>
      )}
      <Users names={found.users} />
      <p className="atlas-card-desc">
        Atlas first makes a backup of the present state. The change happens when
        you close Atlas and start it again.
      </p>
      {found.markedIncomplete && (
        <label className="atlas-card-desc">
          <input
            type="checkbox"
            checked={withoutMissing}
            onChange={(event) => setWithoutMissing(event.target.checked)}
            data-testid="atlas-restore-without-missing"
          />{" "}
          Restore it anyway, without the missing text
        </label>
      )}
      <div className="atlas-restore-actions">
        <button
          type="button"
          className="atlas-btn atlas-btn-primary"
          disabled={found.markedIncomplete && !withoutMissing}
          onClick={() => onRestore({ withoutMissing })}
          data-testid="atlas-restore-start"
        >
          Replace everything with this backup
        </button>
        <button type="button" className="atlas-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

function Done({ work }) {
  return (
    <div
      className="atlas-card-desc atlas-set-stack"
      data-testid="atlas-restore-done"
    >
      <p>
        <strong>The backup from {day(work.found.date)} is in place.</strong> It
        has{" "}
        {contents({
          ...work.found,
          workspaces: work.found.workspaces.length,
        })}
        . One step is left: chat finds your sources only after you make them
        searchable.
      </p>
      {work.keysLeftOut > 0 && (
        <p>
          {amount(work.keysLeftOut, "API key")} from the backup{" "}
          {work.keysLeftOut === 1 ? "was" : "were"} left out, because this Atlas
          no longer had {work.keysLeftOut === 1 ? "it" : "them"} with the same
          limits. Make a new key where you need one.
        </p>
      )}
      {work.found.signIn?.now === "users" &&
        work.found.signIn.after === "none" && (
          <p>
            <strong>Nobody has to sign in to this Atlas any more.</strong> Set a
            password under{" "}
            <Link to="/settings/security" className="underline">
              Password and users
            </Link>
            .
          </p>
        )}
      <Users names={work.users} />
      <TurnedOff
        counts={work.turnedOff ?? {}}
        severalUsers={work.found.signIn?.after === "users"}
      />
      <button
        type="button"
        className="atlas-btn atlas-btn-primary"
        style={{ justifySelf: "start" }}
        onClick={() => document.getElementById("atlas-search-again")?.focus()}
      >
        Go to &ldquo;Make all sources searchable&rdquo;
      </button>
      <details className="atlas-details">
        <summary>Where is what I had before?</summary>
        <div className="atlas-help" style={{ overflowWrap: "anywhere" }}>
          To go back, choose this file here: {work.safetyBackup}. The replaced
          files themselves are also still on this computer. They take up space,
          and Atlas never deletes them. What you added after the restore was
          prepared is only in these folders:
          <ul className="atlas-set-list">
            {work.kept.map((folder) => (
              <li key={folder}>{folder}</li>
            ))}
          </ul>
        </div>
      </details>
    </div>
  );
}

const NO_SWITCH = "This Atlas has no page to turn this on again.";
const OFF = {
  jobs: (count, severalUsers) =>
    severalUsers ? (
      `${amount(count, "scheduled job")}. Atlas runs no scheduled jobs while it has several users, so this stays off.`
    ) : (
      <>
        {amount(count, "scheduled job")}. Turn on what you need under{" "}
        <Link to="/settings/scheduled-jobs" className="underline">
          Scheduled jobs
        </Link>
        .
      </>
    ),
  outside_access: (count) =>
    `Outside apps could read ${amount(count, "workspace")}. Turn it on under “Outside access” on this page.`,
  follows: (count) =>
    `${amount(count, "followed feed")}. Atlas looks at one again when you press “Go on” there, on the page Following.`,
  invites: (count) => (
    <>
      {amount(count, "open invite")}. Make new ones under{" "}
      <Link to="/settings/invites" className="underline">
        Invites
      </Link>
      .
    </>
  ),
  web_updates: () =>
    "Web sources were updated by themselves. To get the new text of a page, add it again.",
  memories: () =>
    "Atlas saved memories from your chats automatically. Turn it on in a chat, under Memories.",
  phones: (count) => `${amount(count, "connected phone")}. ${NO_SWITCH}`,
  chat_widgets: (count) =>
    `${amount(count, "chat window on a website", "chat windows on websites")}. ${NO_SWITCH}`,
};

/** What the backup had turned on, and where a person turns it on again. */
function TurnedOff({ counts, severalUsers }) {
  const names = Object.keys(OFF).filter((name) => counts[name] > 0);
  if (!names.length) return null;
  return (
    <div data-testid="atlas-restore-off">
      These were on in the backup and are off now:
      <ul className="atlas-set-list">
        {names.map((name) => (
          <li key={name}>{OFF[name](counts[name], severalUsers)}</li>
        ))}
      </ul>
    </div>
  );
}

/** Brings a backup back. Nothing changes until Atlas is started again. */
export default function RestoreCard() {
  const [work, setWork] = useState(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const input = useRef(null);
  const state = work?.state;
  const working = sending || WORKING.includes(state);

  async function ask(request) {
    try {
      setWork(await request());
      setError("");
    } catch (problem) {
      setError(
        problem?.status === 401
          ? "Only an administrator can restore a backup."
          : "Atlas did not answer. Try again."
      );
    }
  }

  useEffect(() => {
    ask(() => AtlasAPI.getRestore());
  }, []);

  useEffect(() => {
    if (sending || !WORKING.includes(state)) return;
    const timer = setInterval(() => ask(() => AtlasAPI.getRestore()), 1000);
    return () => clearInterval(timer);
  }, [sending, state]);

  async function choose(event) {
    const [file] = event.target.files;
    // The same file can be chosen again.
    event.target.value = "";
    if (!file) return;
    setSending(true);
    await ask(() => AtlasAPI.checkBackup(file));
    setSending(false);
  }
  const cancel = () => ask(() => AtlasAPI.cancelRestore());
  // It was prepared, and Atlas could not do it at a start.
  const givenUp = state === "failed" && !!work.safetyBackup;

  return (
    <div className="atlas-card" data-testid="atlas-restore-card">
      <h2 className="atlas-card-title">Restore a backup</h2>
      <div className="atlas-set-stack">
        <p className="atlas-card-desc">
          Choose a backup file. Atlas checks it and shows what is in it before
          anything changes.
        </p>
        <input
          ref={input}
          type="file"
          accept=".zip"
          hidden
          onChange={choose}
          data-testid="atlas-restore-file"
        />
        {!working && !BLOCKED.includes(state) && (
          <button
            type="button"
            className="atlas-btn"
            style={{ justifySelf: "start" }}
            onClick={() => input.current.click()}
          >
            Choose a backup file
          </button>
        )}
        <div role="status">
          {working && (
            <p className="atlas-card-desc">
              {state === "preparing"
                ? STEPS[work.step]
                : "Checking the file. A large backup takes a few minutes..."}
            </p>
          )}
          {!working && state === "ready" && (
            <p className="atlas-card-desc" data-testid="atlas-restore-ready">
              <strong>
                The restore has not happened yet. Close Atlas completely and
                start it again.
              </strong>{" "}
              If you have just done that, a part of Atlas was still running.
              Restart the computer, then start Atlas. Until then nothing has
              changed. What you add before the restart is not in the restored
              Atlas and not in the backup of the present state. It is only in
              the folders with the replaced files, which Atlas keeps.
            </p>
          )}
        </div>
        {!working && state === "checked" && (
          <Checked
            found={work.found}
            onRestore={(answer) => ask(() => AtlasAPI.startRestore(answer))}
            onCancel={cancel}
          />
        )}
        {!working && state === "asking" && (
          <>
            <p className="atlas-card-desc" data-testid="atlas-restore-asking">
              <strong>Do you still want this restore?</strong> You prepared this
              restore on {day(work.prepared)}, more than a day ago, so Atlas did
              not do it by itself. The backup is from {day(work.found.date)}. It
              replaces everything that is in Atlas now, also what you added
              since then. Atlas first makes another backup of the present state.
            </p>
            <button
              type="button"
              className="atlas-btn atlas-btn-primary"
              style={{ justifySelf: "start" }}
              onClick={() => ask(() => AtlasAPI.startRestore())}
            >
              Restore at the next start
            </button>
          </>
        )}
        {!working && (WAITS.includes(state) || givenUp) && (
          <button
            type="button"
            className="atlas-btn"
            style={{ justifySelf: "start" }}
            onClick={cancel}
          >
            Do not restore
          </button>
        )}
        {!working && state === "done" && <Done work={work} />}
        {!working && (error || work?.error) && (
          <div className="atlas-backup-error" role="alert">
            {error || work.error}
          </div>
        )}
      </div>
    </div>
  );
}
