"""Portable Full Backup & Restore (Feature #6) for Atlas ICM Vault Sidecar.

Pure Python 3.11+ standard library, cross-platform, strict confinement:
  - Zips the full ICM vault (Layer 0 INDEX.md, Layer 1 _map.md, 00-inbox,
    workspaces/<slug>/CONTEXT.md, references/, 01-originals/, 02-parsed/, 03-notes/).
  - Optionally captures a live AnythingLLM SQLite DB via ``sqlite3.Connection.backup()``
    with ``PRAGMA integrity_check`` verification, and from the folder beside it the saved text
    of every source and the web addresses of links. Nothing else of that folder: it holds keys.
  - Embeds a verified SHA-256 ``backup_manifest.json`` covering every archived file.
  - Restores into a clean isolated destination rejecting zip-slip, symlinks,
    tampered hashes, or byte-size mismatches.
  - Also emits synthetic check bundles directly compatible with
    ``scripts/verify_export_restore.py`` (``verify_bundle`` & ``verify_roundtrip``).
"""

from __future__ import annotations

import contextlib
from datetime import datetime, timezone
import errno
import functools
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import tempfile
import time
from typing import Any
from urllib.parse import quote
import zipfile
import zlib

from cloud_sync import CLOUD_CONFIG_FILENAME
from icm_vault import ICMVault, ICMVaultError, MANIFEST_FILENAME, _parse_frontmatter


class BackupError(Exception):
    """Metadata-only backup or restore error."""


class NoSpace(BackupError):
    """The disk is full."""


class DamagedDatabase(BackupError):
    """The content of a database is broken. A lock or a folder that is not there is another error."""


BACKUP_MANIFEST_NAME = "backup_manifest.json"
ANYTHINGLLM_ARCHIVE_PATH = "anythingllm/anythingllm.db"
DATABASE_FOLDER = ANYTHINGLLM_ARCHIVE_PATH.split("/")[0]
# The web addresses of sources added by link. Atlas keeps them beside its database.
LINK_ADDRESSES_PATH = "atlas-sources/link-addresses.json"
# The saved text of every source, also beside the database.
DOCUMENTS_FOLDER = "documents"
DOCUMENTS_ARCHIVE_PREFIX = f"{DATABASE_FOLDER}/{DOCUMENTS_FOLDER}/"
# The text of files that were dropped into one chat, as Atlas read them.
CHAT_FILES_FOLDER = "direct-uploads"
CHAT_FILES_ARCHIVE_PREFIX = f"{DATABASE_FOLDER}/{CHAT_FILES_FOLDER}/"
# What Find patterns read from the sources, in the vault.
FACTS_DB_FILENAME = "icm_facts.db"
# What a workspace follows, in its folder of the vault.
FOLLOWS_FILENAME = "following.json"
NO_SOURCE_TEXTS = (
    "This older backup does not contain the saved text of web pages and some other sources. "
    "Make all sources searchable brings back what it can, and names the sources to add again."
)
FACTS_DAMAGED = (
    "The results of Find patterns were damaged before this backup, and are in it as they were. "
    "Read sources again makes them new."
)
DISK_FULL = "The disk is full. Make room and try again."
NO_BACKUP = "this file is not an Atlas backup, or it is damaged. Choose another backup"
CONNECT_RELAY_AGAIN = "The phone relay is not connected. Connect it again in the settings."
_CHUNK = 1024 * 1024
_RESERVED_NAMES: frozenset[str] = frozenset(
    {"CON", "PRN", "AUX", "NUL"}
    | {f"{prefix}{n}" for prefix in ("COM", "LPT") for n in range(1, 10)}
)
_HEX_RE = re.compile(r"^[0-9a-f]{64}$")


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _long(path: Path) -> Path:
    """Windows reads no path above about 260 characters, unless it starts like this. Atlas itself writes longer ones."""
    if os.name != "nt" or str(path).startswith("\\\\?\\"):
        return path
    full = os.path.abspath(path)
    return Path("\\\\?\\UNC\\" + full[2:] if full.startswith("\\\\") else "\\\\?\\" + full)


def _shown(path: Path) -> str:
    """The path as people and other programs know it."""
    text = str(path)
    if text.startswith("\\\\?\\UNC\\"):
        return "\\\\" + text[8:]
    return text.removeprefix("\\\\?\\")


def _reason(exc: OSError) -> str | None:
    """Plain words for the two errors that a person can do something about."""
    code = getattr(exc, "winerror", None)
    if exc.errno == errno.ENOSPC or code in (39, 112):
        return DISK_FULL
    parts = re.split(r"[\\/]", str(exc.filename or ""))
    if exc.errno == errno.ENAMETOOLONG or code in (111, 206) or any(len(part) > 255 for part in parts):
        return "The path of a file is too long for this disk. Use a folder with a shorter path."
    return None


def _in_plain_words(what_now: str):
    def wrap(work):
        @functools.wraps(work)
        def run(*args, **kwargs):
            try:
                return work(*args, **kwargs)
            except OSError as exc:
                if reason := _reason(exc):
                    kind = NoSpace if reason == DISK_FULL else BackupError
                    raise kind(f"{reason} {what_now}") from None
                raise

        return run

    return wrap


def _unreadable_folder(exc: OSError) -> None:
    # os.walk leaves out a folder that it cannot read, and says nothing.
    raise BackupError(f"a folder could not be read: {type(exc).__name__}. No backup was made") from None


def _sha256_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    total = 0
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            digest.update(chunk)
            total += len(chunk)
    return digest.hexdigest(), total


def _validate_archive_relpath(relpath: str) -> list[str]:
    if not isinstance(relpath, str) or not relpath or "\x00" in relpath:
        raise BackupError("archive member path is invalid")
    if "\\" in relpath or ":" in relpath or relpath.startswith("/") or relpath.endswith("/"):
        raise BackupError("archive member path must be a normalized relative POSIX path")
    parts = relpath.split("/")
    for part in parts:
        if not part or part in (".", "..") or part.endswith((".", " ")):
            raise BackupError("archive member path contains unsafe traversal component")
        if part.split(".", 1)[0].upper() in _RESERVED_NAMES:
            raise BackupError("archive member path contains reserved OS filename")
    return parts


def _confine_path(target: Path, allowed_root: Path | None) -> Path:
    if "\x00" in str(target):
        raise BackupError("path contains null byte")
    resolved = _long(target).resolve(strict=False)
    if allowed_root is not None:
        root_res = _long(Path(allowed_root)).resolve(strict=True)
        try:
            resolved.relative_to(root_res)
        except ValueError:
            raise BackupError("target path escapes allowed_root confinement") from None
    return resolved


def _row_counts(conn: sqlite3.Connection) -> dict[str, int]:
    names = [name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
    return {name: conn.execute('SELECT count(*) FROM "%s"' % name.replace('"', '""')).fetchone()[0] for name in names}


def _read_only_address(db: Path) -> str:
    """As an address, in which a # or % of a folder name does not end or change the path."""
    return f"file:{quote(str(db))}?mode=ro"


def _sqlite_online_backup(src_db: Path, dst_db: Path, *, may_be_empty: bool = False) -> tuple[str, int]:
    """Copy a live SQLite database and check that the copy has the same tables and rows."""
    if src_db.is_symlink() or not src_db.is_file():
        raise BackupError("anythingllm_db_path must be an existing regular non-symlink file")
    dst_db.parent.mkdir(parents=True, exist_ok=True)
    try:
        address = _read_only_address(src_db.resolve())
        with contextlib.closing(sqlite3.connect(address, uri=True, isolation_level=None)) as src_conn:
            # Counted and copied as of one moment, while Atlas goes on writing.
            src_conn.execute("BEGIN")
            expected = _row_counts(src_conn)
            with contextlib.closing(sqlite3.connect(str(dst_db))) as dst_conn:
                src_conn.backup(dst_conn)
        with contextlib.closing(sqlite3.connect(str(dst_db))) as check_conn:
            row = check_conn.execute("PRAGMA integrity_check").fetchone()
            if not row or str(row[0]).lower() != "ok":
                raise DamagedDatabase("SQLite backup failed PRAGMA integrity_check")
            if not (expected or may_be_empty) or _row_counts(check_conn) != expected:
                raise BackupError("the copy of the database does not hold everything. No backup was made")
    except BackupError:
        raise
    except sqlite3.Error as exc:
        code = getattr(exc, "sqlite_errorcode", 0) & 0xFF
        if code == sqlite3.SQLITE_FULL:
            raise OSError(errno.ENOSPC, "no room for the copy of the database") from None
        damaged = code in (sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB)
        kind = DamagedDatabase if damaged else BackupError
        raise kind(f"SQLite online backup failed: {exc}") from None
    return _sha256_file(dst_db)


def _is_whole(path: Path) -> bool:
    if path.suffix.lower() != ".json":
        return True
    try:
        json.loads(path.read_bytes())
        return True
    except ValueError:
        return False


def _copy_source_text(src: Path, dst: Path) -> bool | None:
    """Copy one saved text, and say whether it can be read. None when it was deleted meanwhile.

    Atlas writes these files in place, so a copy can catch one half written. Such a copy is
    taken again. A file that stays unreadable is damaged already and is kept as it is.
    """
    dst.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(5):
        if attempt:
            time.sleep(0.2)
        try:
            shutil.copyfile(src, dst)
        except FileNotFoundError:
            dst.unlink(missing_ok=True)
            return None
        except OSError as exc:
            if _reason(exc):
                raise
            if attempt == 4:
                raise BackupError(f"a saved text could not be read: {type(exc).__name__}") from None
            continue
        if _is_whole(dst):
            return True
    return False


def _stage_source_texts(documents: Path, stage: Path) -> list[tuple[str, Path, bool]]:
    """Copy the saved text of every source to `stage`. Returns archive path and copy of each, and whether it can be read."""
    if documents.is_symlink():
        raise BackupError("the documents folder must not be a link")
    if not documents.is_dir():
        return []
    root = documents.resolve(strict=True)
    if root != documents.parent.resolve(strict=True) / documents.name:
        raise BackupError("the documents folder must not be a link")
    staged: list[tuple[str, Path, bool]] = []
    for dirpath, dirnames, filenames in os.walk(root, onerror=_unreadable_folder, followlinks=False):
        cur_dir = Path(dirpath)
        dirnames.sort()
        for name in [*dirnames, *filenames]:
            # `resolve` also shows a Windows junction, which is not a symlink.
            path = cur_dir / name
            if path.is_symlink() or path.resolve(strict=False) != path:
                raise BackupError("a link among the saved texts is not permitted")
        for name in sorted(filenames):
            rel = (cur_dir / name).relative_to(root).as_posix()
            arc_path = f"{DOCUMENTS_ARCHIVE_PREFIX}{rel}"
            _validate_archive_relpath(arc_path)
            # A number as name: the real one can be too long below the temporary folder.
            copy = stage / str(len(staged))
            copy = copy.with_suffix(Path(name).suffix)
            whole = _copy_source_text(cur_dir / name, copy)
            if whole is not None:
                staged.append((arc_path, copy, whole))
    return staged


def _missing_sources(db: Path, saved: set[str]) -> list[str]:
    """The names of the sources that the copy of the database lists, but whose text is not among `saved`, the texts that can be read."""
    with contextlib.closing(sqlite3.connect(str(db))) as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'workspace_documents'").fetchone():
            return []
        rows = conn.execute("SELECT docpath, metadata FROM workspace_documents ORDER BY docpath").fetchall()
    have = {path.casefold() for path in saved}
    missing: dict[str, str] = {}
    for docpath, metadata in rows:
        path = str(docpath).replace("\\", "/")
        if f"{DOCUMENTS_ARCHIVE_PREFIX}{path}".casefold() in have:
            continue
        try:
            title = json.loads(metadata or "{}").get("title")
        except (ValueError, AttributeError):
            title = None
        missing[path] = str(title or path.rsplit("/", 1)[-1])
    return list(missing.values())


def _missing_originals(file_map: list[tuple[str, Path]]) -> list[str]:
    """The names of the original files that the lists of the vault name, but that are not among the files to save.

    Atlas never deletes an original, so a missing one is lost.
    """
    have = {name.casefold() for name, _ in file_map}
    missing: list[str] = []
    for name, path in file_map:
        folder, _, file = name.rpartition("/")
        if file != MANIFEST_FILENAME or not re.fullmatch(r"vault/workspaces/[^/]+/01-originals", folder):
            continue
        try:
            sources = json.loads(path.read_bytes())["sources"]
            stored = [(str(s["stored_filename"]), s.get("original_filename")) for s in sources]
        except (ValueError, KeyError, TypeError, AttributeError):
            missing.append(f"The list of original files of {folder.split('/')[2]}")
            continue
        missing += [str(title or file) for file, title in stored if f"{folder}/{file}".casefold() not in have]
    return missing


def _dropped_files(conn: sqlite3.Connection) -> list[str]:
    """The names of the files that chats read. A temporary chat leaves nothing behind, also not here."""
    tables = {name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if not {"workspace_parsed_files", "workspace_threads"} <= tables:
        return []
    names: set[str] = set()
    for (metadata,) in conn.execute(
        "SELECT metadata FROM workspace_parsed_files WHERE threadId IS NULL"
        " OR threadId NOT IN (SELECT id FROM workspace_threads WHERE slug LIKE 'atlas-temporary-%')"
    ):
        try:
            place = json.loads(metadata or "null")["location"]
        except (ValueError, TypeError, KeyError):
            continue
        # Atlas, too, counts only the name.
        name = re.split(r"[\\/]", place)[-1] if isinstance(place, str) else ""
        if name.endswith(".json"):
            names.add(name)
    return sorted(names)


def _stage_dropped_files(storage: Path, db: Path, stage: Path) -> list[tuple[str, Path]]:
    """Copy the files that the chats in this database read. Returns archive path and copy of each."""
    folder = storage / CHAT_FILES_FOLDER
    if folder.is_dir() and folder.resolve(strict=True) != storage.resolve(strict=True) / CHAT_FILES_FOLDER:
        raise BackupError("the folder of files in chats must not be a link")
    with contextlib.closing(sqlite3.connect(str(db))) as conn:
        names = _dropped_files(conn)
    staged: list[tuple[str, Path]] = []
    for name in names:
        arc_path = f"{CHAT_FILES_ARCHIVE_PREFIX}{name}"
        _validate_archive_relpath(arc_path)
        if (folder / name).is_symlink():
            raise BackupError("a link among the files in chats is not permitted")
        copy = stage / f"{len(staged)}.json"
        if _copy_source_text(folder / name, copy) is not None:
            staged.append((arc_path, copy))
    return staged


def _replace_when_free(part: Path | str, target: Path) -> None:
    """Windows refuses this for a moment while another program, such as a virus scanner, holds the file."""
    for attempt in range(20):
        try:
            os.replace(part, target)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.25)


def _add_to_zip(zf: zipfile.ZipFile, arc_path: str, source: Path) -> tuple[str, int]:
    """Add one file and return the hash and size of exactly what went in, also if it changes meanwhile."""
    digest = hashlib.sha256()
    total = 0
    try:
        info = zipfile.ZipInfo.from_file(source, arc_path)
        info.compress_type = zipfile.ZIP_DEFLATED
        with source.open("rb") as fh, zf.open(info, "w", force_zip64=True) as member:
            while chunk := fh.read(_CHUNK):
                digest.update(chunk)
                total += len(chunk)
                member.write(chunk)
    except FileNotFoundError:
        raise BackupError("a file was deleted while the backup was made. Try again") from None
    return digest.hexdigest(), total


def _name_in_message(arc_path: str) -> str:
    """The name for a message. The folder inside a backup keeps an older product name."""
    if arc_path == ANYTHINGLLM_ARCHIVE_PATH:
        return "the Atlas database"
    return f"'{arc_path.removeprefix(ANYTHINGLLM_ARCHIVE_PATH.split('/')[0] + '/')}'"


def _damaged(arc_path: str) -> str:
    return f"{_name_in_message(arc_path)} is damaged in this backup, so it was not restored. Choose another backup"


def _write_verified(zf: zipfile.ZipFile, arc_path: str, target: Path, sha256: str, size: int) -> None:
    """Write one archive member in pieces. It gets its name only after its size and hash match."""
    target.parent.mkdir(parents=True, exist_ok=True)
    handle, part_name = tempfile.mkstemp(prefix=".tmp_restore_", dir=target.parent)
    part = Path(part_name)
    try:
        digest = hashlib.sha256()
        total = 0
        with os.fdopen(handle, "wb") as out, zf.open(arc_path) as member:
            while chunk := member.read(_CHUNK):
                total += len(chunk)
                if total > size:
                    break
                digest.update(chunk)
                out.write(chunk)
        if total != size:
            raise BackupError(_damaged(arc_path))
        if digest.hexdigest() != sha256:
            raise BackupError(_damaged(arc_path))
        _replace_when_free(part, target)
    except (zipfile.BadZipFile, zlib.error, EOFError):
        raise BackupError(_damaged(arc_path)) from None
    finally:
        part.unlink(missing_ok=True)


def _open_backup(zip_path: Path) -> zipfile.ZipFile:
    try:
        return zipfile.ZipFile(zip_path, mode="r")
    except zipfile.BadZipFile:
        raise BackupError("this backup is damaged or not complete, so Atlas cannot open it. Choose another backup") from None
    except OSError:
        raise BackupError("this backup cannot be opened now. Another program may be using it. Try again in a moment") from None


def _category_of(arc_path: str) -> str:
    """The kind of file that Atlas keeps under this name. Any other name is refused.

    SQLite reads a file such as ``anythingllm.db-wal`` together with the database, so the check
    would show another content than the one that is restored.
    """
    if arc_path == ANYTHINGLLM_ARCHIVE_PATH:
        return "anythingllm_db"
    if arc_path == f"{DATABASE_FOLDER}/{LINK_ADDRESSES_PATH}":
        return "link_addresses"
    if arc_path.startswith(DOCUMENTS_ARCHIVE_PREFIX):
        return "source_text"
    if (
        arc_path.startswith(CHAT_FILES_ARCHIVE_PREFIX)
        and arc_path.count("/") == CHAT_FILES_ARCHIVE_PREFIX.count("/")
        and arc_path.endswith(".json")
    ):
        return "chat_file"
    if arc_path.startswith("vault/"):
        return "vault"
    raise BackupError("zip archive contains a file that Atlas does not know")


def _read_manifest(zf: zipfile.ZipFile) -> tuple[dict[str, Any], str, list[tuple[str, str, str, int]]]:
    """Check the names in an archive and its list of files. Nothing is written.

    Returns the manifest, its hash, and archive path, category, hash and size of each file.
    """
    names_seen: set[str] = set()
    same_on_windows: set[str] = set()
    for info in zf.infolist():
        if info.is_dir():
            continue
        mode = (info.external_attr >> 16) & 0xFFFF
        if stat.S_ISLNK(mode):
            raise BackupError("zip archive contains a forbidden symlink entry")
        _validate_archive_relpath(info.filename)
        if info.filename != BACKUP_MANIFEST_NAME:
            _category_of(info.filename)
        if info.filename.casefold() in same_on_windows:
            raise BackupError("zip archive contains duplicate member path")
        same_on_windows.add(info.filename.casefold())
        names_seen.add(info.filename)

    if BACKUP_MANIFEST_NAME not in names_seen:
        raise BackupError(NO_BACKUP)

    try:
        manifest_raw = zf.read(BACKUP_MANIFEST_NAME)
    except (zipfile.BadZipFile, zlib.error, EOFError):
        raise BackupError(NO_BACKUP) from None
    try:
        manifest = json.loads(manifest_raw.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        raise BackupError(NO_BACKUP) from None

    if not isinstance(manifest, dict) or manifest.get("schema_version") != 1:
        raise BackupError("backup_manifest.json schema_version must be 1")
    raw_files = manifest.get("files")
    if not isinstance(raw_files, list):
        raise BackupError("backup_manifest.json files field must be a list")

    entries: list[tuple[str, str, str, int]] = []
    listed: set[str] = set()
    for entry in raw_files:
        if not isinstance(entry, dict):
            raise BackupError("manifest file entry must be an object")
        arc_path = str(entry.get("archive_path") or "")
        declared_sha = str(entry.get("sha256") or "").lower()
        declared_bytes = entry.get("bytes")
        category = str(entry.get("category") or "")

        _validate_archive_relpath(arc_path)
        if not _HEX_RE.fullmatch(declared_sha):
            raise BackupError("manifest entry has invalid sha256")
        if type(declared_bytes) is not int or declared_bytes < 0:
            raise BackupError("manifest entry has invalid byte count")
        if arc_path not in names_seen:
            raise BackupError(f"manifest references missing archive member {_name_in_message(arc_path)}")
        if arc_path in listed:
            raise BackupError("manifest lists a file twice")
        listed.add(arc_path)
        if category != _category_of(arc_path):
            raise BackupError("manifest entry has another category than its place")
        entries.append((arc_path, category, declared_sha, declared_bytes))
    return manifest, hashlib.sha256(manifest_raw).hexdigest(), entries


# As in anything-llm/server/utils/atlas/restoreUsers.js, which decides who gets in after a restore. No passwords.
_PEOPLE = {
    "users": "SELECT id, username, role, suspended, CAST(createdAt AS TEXT) AS createdAt FROM users ORDER BY id",
    "roles": "SELECT name, permissions FROM roles",
    "workspaces": "SELECT id, name, CAST(createdAt AS TEXT) AS createdAt FROM workspaces",
    "workspace_users": "SELECT id, user_id, workspace_id FROM workspace_users",
}


def _database_contents(db: Path) -> dict[str, Any]:
    """What a person would miss: the workspaces, sources and chats in an Atlas database."""
    try:
        with contextlib.closing(sqlite3.connect(str(db))) as conn:
            row = conn.execute("PRAGMA integrity_check").fetchone()
            if not row or str(row[0]).lower() != "ok":
                raise BackupError("the Atlas database in the backup is damaged")
            workspaces = conn.execute("SELECT slug, name FROM workspaces ORDER BY id").fetchall()
            sources = [str(path) for (path,) in conn.execute("SELECT docpath FROM workspace_documents")]
            chats = conn.execute("SELECT count(*) FROM workspace_chats WHERE include = 1").fetchone()[0]
            tables = {name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            several_users = bool(
                "system_settings" in tables
                and conn.execute("SELECT 1 FROM system_settings WHERE label = 'multi_user_mode' AND value = 'true'").fetchone()
            )
            conn.row_factory = sqlite3.Row
            people = {
                table: [dict(row) for row in conn.execute(sql)] if table in tables else [] for table, sql in _PEOPLE.items()
            }
            conn.row_factory = None
            dropped = _dropped_files(conn)
            migrations = [name for (name,) in conn.execute("SELECT migration_name FROM _prisma_migrations ORDER BY migration_name")]
    except sqlite3.Error:
        raise BackupError("the Atlas database in the backup cannot be read") from None
    return {
        "workspaces": [{"slug": slug, "name": name} for slug, name in workspaces],
        "source_paths": sources,
        "dropped_files": dropped,
        "chats": chats,
        "several_users": several_users,
        "people": people,
        "migrations": migrations,
    }


@_in_plain_words("Nothing was changed.")
def inspect_backup_zip(backup_zip: Path | str, *, allowed_root: Path | None = None) -> dict[str, Any]:
    """Check every file in a backup against its hash and say what is in it.

    Only the archive is read. The database goes to a temporary folder that is removed again.
    A damaged backup is a BackupError.
    """
    zip_path = _confine_path(Path(backup_zip), allowed_root)
    if zip_path.is_symlink() or not zip_path.is_file():
        raise BackupError("backup_zip must be an existing regular non-symlink file")
    with _open_backup(zip_path) as zf, tempfile.TemporaryDirectory(prefix="atlas_backup_check_") as stage:
        manifest, manifest_sha, entries = _read_manifest(zf)
        contents: dict[str, Any] | None = None
        texts: set[str] = set()
        dropped: set[str] = set()
        for number, (arc_path, category, sha256, size) in enumerate(entries):
            copy = Path(stage) / f"{number}.db"
            _write_verified(zf, arc_path, copy, sha256, size)
            if category == "anythingllm_db":
                contents = _database_contents(copy)
            elif category == "source_text":
                texts.add(arc_path[len(DOCUMENTS_ARCHIVE_PREFIX) :])
            elif category == "chat_file":
                dropped.add(arc_path[len(CHAT_FILES_ARCHIVE_PREFIX) :])
            copy.unlink()

    if contents is None:
        raise BackupError("the Atlas database is not in this backup")
    paths = contents.pop("source_paths")
    read_by_chats = contents.pop("dropped_files")
    return {
        "outcome": "PASS",
        "stage": "check",
        "created_at": manifest.get("created_at"),
        "manifest_sha256": manifest_sha,
        "marked_incomplete": bool(manifest.get("missing_sources") or manifest.get("source_texts_missing")),
        "files": len(entries),
        "bytes": sum(entry[3] for entry in entries),
        "sources": len(paths),
        "sources_without_text": sum(path not in texts for path in paths),
        "chat_files_missing": sum(name not in dropped for name in read_by_chats),
        **contents,
    }


# What Atlas would start or let in by itself, and how a person sees it turned off.
_TURN_OFF: tuple[tuple[str, str, str], ...] = (
    ("jobs", "scheduled_jobs", "UPDATE scheduled_jobs SET enabled = 0 WHERE enabled != 0"),
    (
        "web_updates",
        "system_settings",
        "UPDATE system_settings SET value = 'disabled' WHERE label = 'experimental_live_file_sync' AND value = 'enabled'",
    ),
    ("phones", "desktop_mobile_devices", "UPDATE desktop_mobile_devices SET approved = 0 WHERE approved != 0"),
    ("chat_widgets", "embed_configs", "UPDATE embed_configs SET enabled = 0 WHERE enabled != 0"),
    ("invites", "invites", "UPDATE invites SET status = 'disabled' WHERE status = 'pending'"),
)


def _close_outside_access(vault_root: Path) -> list[str]:
    """No outside app may read a restored workspace until a person allows it again. Returns those that were open."""
    closed: list[str] = []
    for context in sorted(vault_root.glob("workspaces/*/CONTEXT.md")):
        with context.open(encoding="utf-8", newline="") as file:
            text = file.read()
        if not _parse_frontmatter(text)[0].get("cloud_mcp_allowed"):
            continue
        lines = text.splitlines(keepends=True)
        end = next(n for n, line in enumerate(lines) if n and line.strip() == "---")
        for n, line in enumerate(lines):
            if n < end and line.split(":", 1)[0].strip() == "cloud_mcp_allowed":
                lines[n] = "cloud_mcp_allowed: false\n"
            elif n > end and line.strip() == "- **Cloud MCP Allowed**: `true`":
                lines[n] = "- **Cloud MCP Allowed**: `false`\n"
        text = "".join(lines)
        if _parse_frontmatter(text)[0].get("cloud_mcp_allowed"):
            raise BackupError("the outside access of a restored workspace could not be turned off")
        with context.open("w", encoding="utf-8", newline="") as file:
            file.write(text)
        closed.append(context.parent.name)
    if closed:
        try:
            ICMVault(vault_root).refresh_map()
        except ICMVaultError:
            # Atlas writes the overview again when it is missing.
            (vault_root / "_map.md").unlink(missing_ok=True)
    return closed


def _pause_follows(vault_root: Path) -> int:
    """A followed feed is looked at every hour and adds what is new. In a restored workspace it waits for a person."""
    paused = 0
    for file in sorted(vault_root.glob(f"workspaces/*/{FOLLOWS_FILENAME}")):
        try:
            saved = json.loads(file.read_bytes())
            follows = saved["follows"]
            running = [one for one in follows if not one.get("paused")]
            for one in follows:
                one["paused"] = True
                for piece in one.get("pieces", []):
                    # A piece that a person asked for is added also while its feed is paused.
                    piece["asked"] = False
        except (ValueError, KeyError, TypeError, AttributeError):
            # Atlas follows nothing from a list that it cannot read, and says so.
            continue
        file.write_text(json.dumps(saved, ensure_ascii=False), encoding="utf-8", newline="")
        paused += len(running)
    return paused


def turn_off_connections(vault_root: Path | str, anythingllm_db_path: Path | str) -> dict[str, Any]:
    """Nothing in a restored backup may start, contact the outside or let somebody in by itself.

    Atlas starts a Telegram bot and scheduled jobs that its database calls active, and backups
    from before the phone relay was left out hold its key. A person must turn each on again.
    """
    vault_root = _long(Path(vault_root))
    anythingllm_db_path = _long(Path(anythingllm_db_path))
    relay = vault_root / CLOUD_CONFIG_FILENAME
    had_relay = relay.is_file()
    relay.unlink(missing_ok=True)
    turned_off = {"outside_access": len(_close_outside_access(vault_root)), "follows": _pause_follows(vault_root)}
    try:
        with contextlib.closing(sqlite3.connect(str(anythingllm_db_path))) as conn:
            tables = {name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            connections = 0
            if "external_communication_connectors" in tables:
                connections = conn.execute("UPDATE external_communication_connectors SET active = 0 WHERE active != 0").rowcount
            for name, table, change in _TURN_OFF:
                turned_off[name] = conn.execute(change).rowcount if table in tables else 0
            turned_off["memories"] = 0
            if "system_settings" in tables:
                settings = dict(conn.execute("SELECT label, value FROM system_settings WHERE label LIKE 'memory%'"))
                # Atlas takes a missing setting for on, and reads the chats with the model of the workspace.
                if settings.get("memory_enabled") == "true" and settings.get("memory_auto_extraction", "true") == "true":
                    conn.execute("DELETE FROM system_settings WHERE label = 'memory_auto_extraction'")
                    conn.execute("INSERT INTO system_settings (label, value) VALUES ('memory_auto_extraction', 'false')")
                    turned_off["memories"] = 1
            conn.commit()
    except sqlite3.Error:
        raise BackupError("the connections in the restored database could not be turned off") from None
    return {"phone_relay_removed": had_relay, "connections_turned_off": connections, "turned_off": turned_off}


@_in_plain_words("No backup was made.")
def export_backup_zip(
    vault_root: Path | str,
    output_zip: Path | str,
    *,
    anythingllm_db_path: Path | str | None = None,
    allowed_root: Path | None = None,
) -> dict[str, Any]:
    """Export ICM vault + optional AnythingLLM SQLite DB to a SHA-256 verified zip archive."""
    src_root = _long(Path(vault_root))
    if src_root.is_symlink() or not src_root.is_dir():
        raise BackupError("vault_root must be an existing non-symlink directory")
    resolved_vault = src_root.resolve(strict=True)
    if allowed_root is not None:
        _confine_path(resolved_vault, allowed_root)

    out_path = _confine_path(Path(output_zip), allowed_root)
    if out_path.is_symlink():
        raise BackupError("output_zip must not be a symlink")
    out_path.parent.mkdir(parents=True, exist_ok=True)

    # Collect all regular non-symlink files inside vault_root
    entries: list[dict[str, Any]] = []
    file_map: list[tuple[str, Path]] = []
    workspaces_found: set[str] = set()
    relay_left_out = False

    for dirpath, dirnames, filenames in os.walk(resolved_vault, onerror=_unreadable_folder, followlinks=False):
        cur_dir = Path(dirpath)
        # Reject symlinked subdirectories
        for d in list(dirnames):
            if (cur_dir / d).is_symlink():
                raise BackupError("symlinked directory inside vault is not permitted")
        dirnames.sort()
        for fname in sorted(filenames):
            if fname.startswith(".tmp_") or fname.endswith(("-wal", "-shm")):
                continue
            fpath = cur_dir / fname
            if fpath.is_symlink():
                raise BackupError("symlinked file inside vault is not permitted")
            rel = fpath.relative_to(resolved_vault).as_posix()
            if rel == CLOUD_CONFIG_FILENAME:
                # It holds the key of the phone relay. No key goes into a backup.
                relay_left_out = True
                continue
            _validate_archive_relpath(rel)
            arc_path = f"vault/{rel}"
            if rel.startswith("workspaces/"):
                parts = rel.split("/")
                if len(parts) >= 2:
                    workspaces_found.add(parts[1])
            entries.append(
                {
                    "archive_path": arc_path,
                    "vault_relative_path": rel,
                    "category": "vault",
                }
            )
            file_map.append((arc_path, fpath))

    tmp_dir_obj = tempfile.TemporaryDirectory(prefix="atlas_backup_stage_")
    try:
        stage_dir = Path(tmp_dir_obj.name)
        db_record: dict[str, Any] | None = None
        source_texts = 0
        missing: list[str] = []
        facts_damaged = False
        chat_files = 0
        facts = resolved_vault / FACTS_DB_FILENAME
        if facts.is_file() and facts.stat().st_size:
            # SQLite keeps its newest entries in a file beside it, so a plain copy can lack them.
            staged_facts = stage_dir / FACTS_DB_FILENAME
            try:
                _sqlite_online_backup(facts, staged_facts, may_be_empty=True)
            except DamagedDatabase:
                # It goes in as it is, and the person is told. "Read sources again" makes it anew.
                facts_damaged = True
            else:
                file_map = [(arc, staged_facts if path == facts else path) for arc, path in file_map]
        if anythingllm_db_path is not None:
            # Not strict: in a network folder that fails while Atlas has the file open.
            db_src = _long(Path(anythingllm_db_path)).resolve()
            staged_db = stage_dir / "anythingllm.db"
            db_sha, db_size = _sqlite_online_backup(db_src, staged_db)
            db_record = {
                "archive_path": ANYTHINGLLM_ARCHIVE_PATH,
                "category": "anythingllm_db",
                "sha256": db_sha,
                "bytes": db_size,
                "integrity_check": "ok",
            }
            entries.append(db_record)
            file_map.append((ANYTHINGLLM_ARCHIVE_PATH, staged_db))

            addresses = db_src.parent / LINK_ADDRESSES_PATH
            if addresses.is_symlink():
                raise BackupError("the link address file must not be a symlink")
            if addresses.is_file():
                # A copy, because Atlas can change the file meanwhile.
                staged_addresses = stage_dir / "link-addresses.json"
                shutil.copyfile(addresses, staged_addresses)
                sha, size = _sha256_file(staged_addresses)
                arc_path = f"{DATABASE_FOLDER}/{LINK_ADDRESSES_PATH}"
                entries.append(
                    {"archive_path": arc_path, "category": "link_addresses", "sha256": sha, "bytes": size}
                )
                file_map.append((arc_path, staged_addresses))

            # After the database, so that every source it lists has its text here.
            readable: set[str] = set()
            for arc_path, copy, whole in _stage_source_texts(db_src.parent / DOCUMENTS_FOLDER, stage_dir / "texts"):
                sha, size = _sha256_file(copy)
                entries.append(
                    {"archive_path": arc_path, "category": "source_text", "sha256": sha, "bytes": size}
                )
                file_map.append((arc_path, copy))
                source_texts += 1
                if whole:
                    readable.add(arc_path)
            missing = _missing_sources(staged_db, readable)
            for arc_path, copy in _stage_dropped_files(db_src.parent, staged_db, stage_dir / "chat-files"):
                entries.append({"archive_path": arc_path, "category": "chat_file"})
                file_map.append((arc_path, copy))
                chat_files += 1

        missing = list(dict.fromkeys([*missing, *_missing_originals(file_map)]))

        # Atlas goes on working meanwhile. So the list of checksums is written last, from what went in.
        tmp_zip = stage_dir / "export.zip"
        with zipfile.ZipFile(tmp_zip, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
            for entry, (arc_path, real_path) in zip(entries, file_map, strict=True):
                entry["sha256"], entry["bytes"] = _add_to_zip(zf, arc_path, real_path)

            total_bytes = sum(item["bytes"] for item in entries)
            manifest = {
                "schema_version": 1,
                "format": "atlas-icm-portable-backup",
                "created_at": _utc_now(),
                "workspaces": sorted(workspaces_found),
                "anythingllm_db_included": db_record is not None,
                "source_texts_included": source_texts,
                "missing_sources": len(missing),
                "chat_files_included": chat_files,
                "phone_relay_left_out": relay_left_out,
                "total_files": len(entries),
                "total_bytes": total_bytes,
                "files": entries,
            }
            manifest_bytes = (
                json.dumps(manifest, indent=2, ensure_ascii=False, sort_keys=True) + "\n"
            ).encode("utf-8")
            manifest_sha = hashlib.sha256(manifest_bytes).hexdigest()
            zf.writestr(BACKUP_MANIFEST_NAME, manifest_bytes)

        # It gets its name only when it is whole, so that half a backup is never taken for one.
        handle, part_name = tempfile.mkstemp(prefix=".tmp_backup_", dir=out_path.parent)
        os.close(handle)
        try:
            shutil.copy2(tmp_zip, part_name)
            _replace_when_free(part_name, out_path)
        finally:
            Path(part_name).unlink(missing_ok=True)
        zip_sha, zip_bytes = _sha256_file(out_path)
    finally:
        tmp_dir_obj.cleanup()

    return {
        "outcome": "INCOMPLETE" if missing else "PASS",
        "stage": "export",
        "output_zip": _shown(out_path),
        "zip_sha256": zip_sha,
        "zip_bytes": zip_bytes,
        "manifest_sha256": manifest_sha,
        "files_archived": len(entries),
        "bytes_archived": total_bytes,
        "workspaces": sorted(workspaces_found),
        "anythingllm_db_included": db_record is not None,
        "source_texts_included": source_texts,
        "missing_sources": missing,
        "warning": FACTS_DAMAGED if facts_damaged else None,
        "chat_files_included": chat_files,
    }


@_in_plain_words("The restore is not complete. Choose a new folder for the next one.")
def restore_backup_zip(
    backup_zip: Path | str,
    restore_dir: Path | str,
    *,
    allowed_root: Path | None = None,
    restore_anythingllm_db_to: Path | str | None = None,
) -> dict[str, Any]:
    """Restore an Atlas portable backup zip into a clean isolated destination with SHA-256 verification."""
    zip_path = _confine_path(Path(backup_zip), allowed_root)
    if zip_path.is_symlink() or not zip_path.is_file():
        raise BackupError("backup_zip must be an existing regular non-symlink file")

    dst_root = _confine_path(Path(restore_dir), allowed_root)
    if dst_root.is_symlink():
        raise BackupError("restore_dir must not be a symlink")
    if dst_root.exists():
        if not dst_root.is_dir():
            raise BackupError("restore_dir must be a directory")
        if any(dst_root.iterdir()):
            raise BackupError("restore_dir must be empty for clean isolated restore")
    else:
        dst_root.mkdir(parents=True, exist_ok=True)
    resolved_dst = dst_root.resolve(strict=True)

    if restore_anythingllm_db_to is not None:
        db_target = _confine_path(Path(restore_anythingllm_db_to), allowed_root)
        documents = db_target.parent / DOCUMENTS_FOLDER
        if (
            db_target.exists()
            or (db_target.parent / LINK_ADDRESSES_PATH).exists()
            or (documents.is_dir() and any(documents.iterdir()))
            or (db_target.parent / CHAT_FILES_FOLDER).exists()
        ):
            raise BackupError("the place for the restored database already holds one. Choose a new folder")

    with _open_backup(zip_path) as zf:
        # 1. Inspect every member for safety BEFORE writing anything
        manifest, manifest_sha, entries = _read_manifest(zf)

        # 2. Extract and verify SHA-256 + byte size of every declared file
        vault_out = resolved_dst / "vault"
        vault_out.mkdir(parents=True, exist_ok=True)
        files_restored = 0
        bytes_restored = 0
        source_texts = 0
        anythingllm_db_restored_path: str | None = None

        for arc_path, category, declared_sha, declared_bytes in entries:
            parts = arc_path.split("/")
            if category == "anythingllm_db" and restore_anythingllm_db_to is not None:
                target = _confine_path(Path(restore_anythingllm_db_to), allowed_root)
            elif category == "link_addresses" and restore_anythingllm_db_to is not None:
                target = _confine_path(
                    Path(restore_anythingllm_db_to).parent / LINK_ADDRESSES_PATH, allowed_root
                )
            elif category == "source_text" and restore_anythingllm_db_to is not None:
                documents = _confine_path(
                    Path(restore_anythingllm_db_to).parent / DOCUMENTS_FOLDER, allowed_root
                )
                documents.mkdir(parents=True, exist_ok=True)
                target = _confine_path(documents.joinpath(*parts[2:]), documents)
            elif category == "chat_file" and restore_anythingllm_db_to is not None:
                target = _confine_path(
                    Path(restore_anythingllm_db_to).parent / CHAT_FILES_FOLDER / parts[-1], allowed_root
                )
            else:
                target = resolved_dst.joinpath(*parts)
                target.resolve(strict=False).relative_to(resolved_dst)

            _write_verified(zf, arc_path, target, declared_sha, declared_bytes)
            files_restored += 1
            bytes_restored += declared_bytes
            source_texts += category == "source_text"

            if category == "anythingllm_db":
                with contextlib.closing(sqlite3.connect(str(target))) as conn:
                    row = conn.execute("PRAGMA integrity_check").fetchone()
                    if not row or str(row[0]).lower() != "ok":
                        raise BackupError("restored Atlas database failed integrity check")
                anythingllm_db_restored_path = _shown(target.resolve(strict=True))

        # Ensure standard ICM empty directories exist in restored vault
        (vault_out / "00-inbox").mkdir(parents=True, exist_ok=True)
        (vault_out / "workspaces").mkdir(parents=True, exist_ok=True)
        for ws_slug in list(manifest.get("workspaces") or []):
            ws_path = vault_out / "workspaces" / str(ws_slug)
            if ws_path.is_dir():
                for sub in ("references", "01-originals", "02-parsed", "03-notes"):
                    (ws_path / sub).mkdir(parents=True, exist_ok=True)
        closed_to_other_apps = _close_outside_access(vault_out)

    return {
        "outcome": "PASS",
        "stage": "restore",
        "isolated_destination": True,
        "restore_dir": _shown(resolved_dst),
        "restored_vault_root": _shown(vault_out.resolve(strict=True)),
        "manifest_sha256": manifest_sha,
        "files_restored": files_restored,
        "bytes_restored": bytes_restored,
        "workspaces_restored": list(manifest.get("workspaces") or []),
        "closed_to_other_apps": closed_to_other_apps,
        "anythingllm_db_restored": anythingllm_db_restored_path is not None,
        "anythingllm_db_path": anythingllm_db_restored_path,
        "source_texts_restored": source_texts,
        "not_in_backup": (
            NO_SOURCE_TEXTS
            if anythingllm_db_restored_path and "source_texts_included" not in manifest
            else None
        ),
        "connect_again": CONNECT_RELAY_AGAIN if manifest.get("phone_relay_left_out") else None,
    }


def emit_a06_verification_bundle(
    vault: ICMVault,
    bundle_dir: Path | str,
    *,
    allowed_root: Path,
    stage: str = "export",
    duplicate_files: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Emit a synthetic verification bundle directly verifiable by ``scripts/verify_export_restore.py``.

    Collects logical sources across all workspaces in ``vault``, deduplicates by
    ``source_id`` (merging workspace/collection memberships), copies byte-exact
    originals into ``bundle_dir/originals/``, and writes ``bundle_manifest.json``.
    """
    if stage not in ("export", "restore"):
        raise BackupError("stage must be 'export' or 'restore'")

    dst = _confine_path(Path(bundle_dir), allowed_root)
    if dst.exists() and any(dst.iterdir()):
        raise BackupError("bundle_dir must be empty")
    dst.mkdir(parents=True, exist_ok=True)
    orig_out = dst / "originals"
    orig_out.mkdir(parents=True, exist_ok=True)

    by_source_id: dict[str, dict[str, Any]] = {}
    notes_out: list[dict[str, Any]] = []
    seen_notes: set[str] = set()

    for ws in vault.list_workspaces():
        slug = ws["workspace"]
        for src in vault.list_originals(slug):
            sid = src["source_id"]
            real_path = vault.get_original_path(slug, src["stored_filename"])
            if sid not in by_source_id:
                ext = real_path.suffix or ""
                bundle_fname = f"{sid}{ext}"
                shutil.copy2(real_path, orig_out / bundle_fname)
                locators = list(src.get("locators") or [])
                if not locators:
                    if src.get("physical_pages"):
                        locators = [{"page": p} for p in range(1, int(src["physical_pages"]) + 1)]
                    else:
                        locators = [{"locator": "full text"}]
                by_source_id[sid] = {
                    "source_id": sid,
                    "app_document_id": f"icm-{sid}",
                    "relative_path": f"originals/{bundle_fname}",
                    "sha256": src["sha256"],
                    "bytes": int(src["byte_size"]),
                    "collections": [slug],
                    "locators": locators,
                }
            else:
                if slug not in by_source_id[sid]["collections"]:
                    by_source_id[sid]["collections"].append(slug)

        for note in vault.list_notes(slug):
            nid = note["note_id"]
            if nid in seen_notes:
                continue
            seen_notes.add(nid)
            notes_out.append(
                {
                    "note_id": nid,
                    "title": note["title"],
                    "editable": bool(note.get("editable", True)),
                    "citations": list(note["citations"]),
                }
            )

    sources_list = []
    for sid in sorted(by_source_id.keys()):
        item = by_source_id[sid]
        item["collections"] = sorted(item["collections"])
        sources_list.append(item)

    bundle_doc: dict[str, Any] = {
        "schema_version": 1,
        "evidence_class": "synthetic-only",
        "stage": stage,
        "sources": sources_list,
        "notes": notes_out,
    }

    if duplicate_files:
        dups_dir = dst / "duplicates"
        dups_dir.mkdir(parents=True, exist_ok=True)
        dup_entries = []
        for idx, dup in enumerate(duplicate_files, start=1):
            src_path = Path(dup["path"]).resolve(strict=True)
            dup_name = f"dup_{idx}_{src_path.name}"
            shutil.copy2(src_path, dups_dir / dup_name)
            sha, size = _sha256_file(dups_dir / dup_name)
            dup_entries.append(
                {
                    "relative_path": f"duplicates/{dup_name}",
                    "source_id": dup["source_id"],
                    "sha256": sha,
                    "bytes": size,
                    "app_document_id": f"icm-{dup['source_id']}",
                }
            )
        bundle_doc["duplicates"] = dup_entries

    manifest_path = dst / "bundle_manifest.json"
    raw = (json.dumps(bundle_doc, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
    manifest_path.write_bytes(raw)
    return {
        "bundle_dir": _shown(dst.resolve(strict=True)),
        "bundle_manifest_sha256": hashlib.sha256(raw).hexdigest(),
        "sources_count": len(sources_list),
        "notes_count": len(notes_out),
        "stage": stage,
    }
