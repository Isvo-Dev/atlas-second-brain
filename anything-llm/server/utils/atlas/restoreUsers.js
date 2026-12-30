// Who gets into Atlas after a restore. A backup brings its users back, but not
// what was taken away from them since then, and it locks no administrator out.
const { isBuiltInRole, permissionsFor } = require("../permissions");

const PEOPLE = {
  users:
    "SELECT id, username, role, suspended, CAST(createdAt AS TEXT) AS createdAt FROM users ORDER BY id",
  roles: "SELECT name, permissions FROM roles",
  workspaces:
    "SELECT id, name, CAST(createdAt AS TEXT) AS createdAt FROM workspaces",
  workspace_users: "SELECT id, user_id, workspace_id FROM workspace_users",
};

const hasTable = (db, table) =>
  !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);

/** Users, roles, workspaces and their members of an open Atlas database. */
const readPeople = (db) =>
  Object.fromEntries(
    Object.entries(PEOPLE).map(([table, sql]) => [
      table,
      hasTable(db, table) ? db.prepare(sql).all() : [],
    ])
  );

/** The same for a database file. */
function readPeopleOf(file) {
  const Database = require("better-sqlite3");
  const db = new Database(file, { fileMustExist: true });
  try {
    return readPeople(db);
  } finally {
    db.close();
  }
}

/** What a role allows. `roles` are the custom ones of the same database. */
function rightsOf(role, roles) {
  let permissions = null;
  try {
    permissions = JSON.parse(
      roles.find(({ name }) => name === role).permissions
    );
  } catch {
    // A built-in role, or one that allows nothing.
  }
  return permissionsFor({ role, permissions });
}

/** A number can be given out twice, so the time something was made counts too. */
const same = (a) => (b) => a.id === b.id && a.createdAt === b.createdAt;

/**
 * What a restore must change in the users of a backup.
 * @param {object} back - `readPeople` of the backup
 * @param {object} now - `readPeople` of this Atlas. Without users on a new
 * computer, and then nothing can have been taken away.
 */
function limitsFor(back, now) {
  const limits = {
    administrators: [], // today's, with their user in the backup if there is one
    suspend: [],
    fewer: [], // with the role they get
    noRole: [], // no role in the backup allows as little as theirs does now
    endMembers: [], // memberships that today does not allow, by number
    access: [], // whose access that is, if the workspace still exists here
    closed: [], // workspaces that no longer exist here
    rename: [], // others in the backup with the name of one of today's administrators
  };
  if (!now.users.length || !back.users.length) return limits;

  limits.administrators = now.users
    .filter((user) => user.role === "admin" && !user.suspended)
    .map((admin) => ({
      admin,
      // A second attempt finds the one that the first one has put there.
      found:
        back.users.find(same(admin)) ??
        back.users.find(
          (user) =>
            user.username === admin.username &&
            user.createdAt === admin.createdAt
        ),
    }));
  const staying = limits.administrators.map(({ found }) => found);
  const others = back.users.filter((user) => !staying.includes(user));

  const names = new Set(
    [...back.users, ...now.users].map(({ username }) => username)
  );
  for (const user of others) {
    if (
      !limits.administrators.some(
        ({ admin }) => admin.username === user.username
      )
    )
      continue;
    const wanted = `${user.username}-from-backup`;
    let name = wanted;
    for (let n = 2; names.has(name); n++) name = `${wanted}-${n}`;
    names.add(name);
    limits.rename.push({ ...user, username: name });
  }

  for (const user of others) {
    const today = now.users.find(same(user));
    if ((!today || today.suspended) && !user.suspended)
      limits.suspend.push(user);
    if (!today) continue;
    const held = rightsOf(today.role, now.roles);
    const fits = (role) =>
      role !== "admin" &&
      (isBuiltInRole(role) || back.roles.some(({ name }) => name === role)) &&
      rightsOf(role, back.roles).every((right) => held.includes(right));
    // A custom role can allow more in the backup than it does now.
    if (fits(user.role)) continue;
    const role = [today.role, "default"].find(fits);
    if (role) limits.fewer.push({ ...user, role });
    else limits.noRole.push(user);
  }

  for (const member of back.workspace_users) {
    const user = back.users.find(({ id }) => id === member.user_id);
    const workspace = back.workspaces.find(
      ({ id }) => id === member.workspace_id
    );
    const administrator = limits.administrators.find(
      ({ found }) => found && found === user
    );
    const today = administrator?.admin ?? (user && now.users.find(same(user)));
    const here = workspace && now.workspaces.some(same(workspace));
    const allowed =
      today &&
      here &&
      now.workspace_users.some(
        ({ user_id, workspace_id }) =>
          user_id === today.id && workspace_id === workspace.id
      );
    if (allowed) continue;
    limits.endMembers.push(member.id);
    // Administrators see every workspace, and who is removed is suspended.
    if (!today || !workspace || administrator) continue;
    if (here) limits.access.push(`${user.username} (${workspace.name})`);
    else if (!limits.closed.includes(workspace.name))
      limits.closed.push(workspace.name);
  }
  return limits;
}

/** The names, for the page. */
const namesOf = ({
  administrators,
  suspend,
  fewer,
  noRole,
  access,
  closed,
  rename,
}) => ({
  administrators: administrators.map(({ admin }) => admin.username),
  suspended: suspend.map(({ username }) => username),
  fewer: fewer.map(({ username }) => username),
  access,
  closed,
  noRole: noRole.map(({ username }) => username),
  renamed: rename.map(({ username }) => username),
});

const COPIED = [
  "username",
  "password",
  "role",
  "suspended",
  "seen_recovery_codes",
  "createdAt",
  "lastUpdatedAt",
  "dailyMessageLimit",
  "bio",
];

function copyAdministrator(db, live, { admin, found }) {
  const row = live.prepare("SELECT * FROM users WHERE id = ?").get(admin.id);
  let id = found?.id;
  if (found)
    db.prepare(
      "UPDATE users SET username = ?, password = ?, role = 'admin', suspended = 0 WHERE id = ?"
    ).run(row.username, row.password, id);
  else {
    const columns = COPIED.filter((column) => column in row);
    const taken = db.prepare("SELECT 1 FROM users WHERE id = ?").get(admin.id);
    id = db
      .prepare(
        `INSERT INTO users (id, ${columns}) VALUES (?${", ?".repeat(columns.length)})`
      )
      .run(
        taken ? null : admin.id,
        ...columns.map((column) => row[column])
      ).lastInsertRowid;
  }
  // An old code would open the account as an old password does.
  if (!hasTable(db, "recovery_codes") || !hasTable(live, "recovery_codes"))
    return;
  db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(id);
  const codes = live
    .prepare(
      "SELECT code_hash, createdAt FROM recovery_codes WHERE user_id = ?"
    )
    .all(admin.id);
  for (const { code_hash, createdAt } of codes)
    db.prepare(
      "INSERT INTO recovery_codes (user_id, code_hash, createdAt) VALUES (?, ?, ?)"
    ).run(id, code_hash, createdAt);
}

/**
 * Changes the users in a restored database that is not in use yet. It can run
 * again on the same database after an attempt that was undone.
 * @param {{live: string, fresh: string}} files - The databases
 * @returns {object} The names, see `namesOf`
 */
function limitUsers({ live, fresh }) {
  const fs = require("fs");
  const Database = require("better-sqlite3");
  if (!fs.existsSync(live))
    return namesOf(limitsFor({ users: [] }, { users: [] }));
  const open = (file) => new Database(file, { fileMustExist: true });
  const present = open(live);
  try {
    const db = open(fresh);
    try {
      const limits = limitsFor(readPeople(db), readPeople(present));
      const set = (column) =>
        db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`);
      db.transaction(() => {
        for (const id of limits.endMembers)
          db.prepare("DELETE FROM workspace_users WHERE id = ?").run(id);
        for (const { id } of limits.suspend) set("suspended").run(1, id);
        for (const { id, role } of limits.fewer) set("role").run(role, id);
        for (const { id } of limits.noRole) {
          set("role").run("default", id);
          set("suspended").run(1, id);
        }
        for (const { id, username } of limits.rename)
          set("username").run(username, id);
        // Two administrators can have exchanged their names since then.
        for (const { found } of limits.administrators)
          if (found) set("username").run(null, found.id);
        for (const administrator of limits.administrators)
          copyAdministrator(db, present, administrator);
      })();
      return namesOf(limits);
    } finally {
      db.close();
    }
  } finally {
    present.close();
  }
}

module.exports = { hasTable, limitUsers, limitsFor, namesOf, readPeopleOf };
