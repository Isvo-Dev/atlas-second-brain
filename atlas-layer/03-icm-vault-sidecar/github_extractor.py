"""GitHub Repository Auto-Extractor & Summarizer for Atlas ICM Vault Sidecar.

Pure Python 3.11+ standard library:
  - Scans reel captions, Whisper transcripts, and visual OCR frames for
    ``github.com/<owner>/<repo>`` URLs and clean ``<owner>/<repo>`` repo references.
  - Fetches public GitHub REST API metadata + ``README.md`` when ``enrich_github=True``
    with graceful offline / rate-limit / 404 fallback (zero tokens required).
  - Summarizes what the repo does, stars/license/language, install/usage, and when an
    agent should use it — using local loopback Ollama (``qwen3:4b-instruct``) when
    available with a clean deterministic README fallback when Ollama is offline.
  - Writes linked ``repo-<owner>-<repo>.md`` cards into workspace ``02-parsed/`` with
    ``doc_type: "repo"``, ``source_reel``, and ``repo_url`` frontmatter so they appear
    as connected ``group: "repo"`` nodes in the Atlas 3D Mindmap.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import socket
from typing import Any, Callable
import urllib.error
from urllib.parse import quote, urlsplit
import urllib.request

from icm_vault import ICMVault, _atomic_write_text, _confine_path, _yaml_quote, validate_slug


_ALLOWED_LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost"})
_DEFAULT_SUMMARY_MODEL = "qwen3:4b-instruct"
_DEFAULT_KEEP_ALIVE = "2m"
_USER_AGENT = "Atlas-Second-Brain/1.0 (local-first-research)"

# Full GitHub URLs (with or without scheme)
_GITHUB_URL_RE = re.compile(
    r"(?:https?://)?(?:www\.)?github\.com/"
    r"([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/"
    r"([A-Za-z0-9_.-]{1,100})(?=$|[\s/?#)\]}\"'`,;:!])",
    re.IGNORECASE,
)

# Shorthand owner/repo references in explicit repo context (backticks or repo/install cues)
_SHORTHAND_BACKTICK_RE = re.compile(
    r"`([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/([A-Za-z0-9][A-Za-z0-9_.-]{1,80})`"
)
_SHORTHAND_CONTEXT_RE = re.compile(
    r"\b(?:github|repo|repository|git\s+clone|gh\s+repo\s+clone|npx|uvx|pip\s+install\s+git\+https?://github\.com/|package|library|tool|framework|plugin)\s*[:=]?\s*"
    r"([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/([A-Za-z0-9][A-Za-z0-9_.-]{1,80})(?=$|[\s.,;:!?)\]}\"'])",
    re.IGNORECASE,
)

# GitHub site top-level non-owner routes to ignore
_GITHUB_RESERVED_OWNERS: frozenset[str] = frozenset(
    {
        "about",
        "account",
        "apps",
        "blog",
        "collections",
        "contact",
        "customer-stories",
        "enterprise",
        "events",
        "explore",
        "features",
        "gist",
        "issues",
        "login",
        "logout",
        "marketplace",
        "new",
        "notifications",
        "organizations",
        "orgs",
        "pricing",
        "pulls",
        "readme",
        "search",
        "security",
        "settings",
        "signup",
        "site",
        "sponsors",
        "stars",
        "team",
        "topics",
        "trending",
        "users",
    }
)

# Common slash pairs that are NOT GitHub repos
_SHORTHAND_STOP_OWNERS: frozenset[str] = frozenset(
    {
        "ai",
        "and",
        "api",
        "app",
        "application",
        "apps",
        "audio",
        "backend",
        "ci",
        "client",
        "code",
        "commands",
        "cpu",
        "css",
        "dark",
        "data",
        "dev",
        "docs",
        "enable",
        "etc",
        "file",
        "font",
        "frontend",
        "git",
        "gpu",
        "html",
        "http",
        "https",
        "image",
        "in",
        "input",
        "ios",
        "js",
        "json",
        "light",
        "linux",
        "local",
        "mac",
        "macos",
        "md",
        "ml",
        "model",
        "models",
        "multipart",
        "node",
        "npm",
        "off",
        "on",
        "open",
        "or",
        "os",
        "out",
        "output",
        "owner",
        "pdf",
        "pros",
        "python",
        "read",
        "repo",
        "repos",
        "rest",
        "src",
        "stdin",
        "stdout",
        "steps",
        "text",
        "tmp",
        "tool",
        "tools",
        "true",
        "ts",
        "ui",
        "unix",
        "url",
        "urls",
        "user",
        "usr",
        "utf",
        "ux",
        "var",
        "video",
        "web",
        "website",
        "websites",
        "win",
        "windows",
        "write",
        "yes",
    }
)

_SHORTHAND_STOP_REPOS: frozenset[str] = frozenset(
    {
        "all",
        "android",
        "apps",
        "backend",
        "cd",
        "code",
        "commands",
        "cons",
        "css",
        "dark",
        "false",
        "frontend",
        "gif",
        "gpu",
        "html",
        "jpeg",
        "jpg",
        "js",
        "json",
        "light",
        "linux",
        "mac",
        "macos",
        "ml",
        "models",
        "mp3",
        "mp4",
        "mpeg",
        "no",
        "none",
        "null",
        "off",
        "on",
        "or",
        "output",
        "pdf",
        "plain",
        "png",
        "prod",
        "repo",
        "repos",
        "server",
        "steps",
        "text",
        "tools",
        "true",
        "ts",
        "txt",
        "urls",
        "ux",
        "wav",
        "web",
        "webp",
        "website",
        "websites",
        "windows",
        "write",
        "xml",
        "yaml",
        "yes",
    }
)

_INSTALL_LINE_RE = re.compile(
    r"^\s*(?:\$\s*)?(?:pip3?\s+install|uv\s+(?:pip\s+install|add|tool\s+install)|"
    r"uvx\s+|npm\s+(?:i|install)|npx\s+|pnpm\s+(?:add|install)|yarn\s+add|"
    r"brew\s+install|cargo\s+install|go\s+install|docker\s+(?:run|pull)|"
    r"git\s+clone|ollama\s+(?:run|pull)|conda\s+install)\b.*",
    re.IGNORECASE,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _clean_repo_name(raw_repo: str) -> str:
    repo = raw_repo.strip().rstrip(".,;:!?)\]}\"'`")
    if repo.lower().endswith(".git") and len(repo) > 4:
        repo = repo[:-4]
    return repo.strip(".")


def _is_valid_owner_repo(owner: str, repo: str, *, strict_shorthand: bool = False) -> bool:
    if not owner or not repo:
        return False
    o_low = owner.lower()
    r_low = repo.lower()
    if o_low in _GITHUB_RESERVED_OWNERS:
        return False
    if r_low in ("", ".", "..") or "/" in repo or "\\" in repo:
        return False
    # Reject numeric ratios / dates like 16/9, 2026/12, 3/4
    if owner.isdigit() or repo.isdigit():
        return False
    if strict_shorthand:
        if len(owner) < 2 or len(repo) < 2:
            return False
        if o_low in _SHORTHAND_STOP_OWNERS or r_low in _SHORTHAND_STOP_REPOS:
            return False
        # Avoid file paths ending in common document/media extensions in shorthand mode
        if re.search(
            r"\.(?:md|txt|json|yaml|yml|toml|py|js|jsx|ts|tsx|css|html|png|jpg|jpeg|mp4|pdf|zip|log|csv|sql)$",
            r_low,
        ):
            return False
    return True


def extract_github_repos(text: str, *, max_repos: int = 8) -> list[dict[str, str]]:
    """Detect unique GitHub repositories mentioned in text (URLs first, then clean shorthand)."""
    if not isinstance(text, str) or not text.strip():
        return []

    found: list[dict[str, str]] = []
    seen: set[str] = set()

    def _add(owner: str, raw_repo: str, source_match: str, *, strict_shorthand: bool) -> None:
        if len(found) >= max_repos:
            return
        clean_owner = owner.strip()
        clean_repo = _clean_repo_name(raw_repo)
        if not _is_valid_owner_repo(clean_owner, clean_repo, strict_shorthand=strict_shorthand):
            return
        key = f"{clean_owner.lower()}/{clean_repo.lower()}"
        if key in seen:
            return
        seen.add(key)
        found.append(
            {
                "owner": clean_owner,
                "repo": clean_repo,
                "full_name": f"{clean_owner}/{clean_repo}",
                "repo_url": f"https://github.com/{clean_owner}/{clean_repo}",
                "source_match": source_match,
            }
        )

    for m in _GITHUB_URL_RE.finditer(text):
        _add(m.group(1), m.group(2), "url", strict_shorthand=False)

    for m in _SHORTHAND_BACKTICK_RE.finditer(text):
        _add(m.group(1), m.group(2), "shorthand_code", strict_shorthand=True)

    for m in _SHORTHAND_CONTEXT_RE.finditer(text):
        _add(m.group(1), m.group(2), "shorthand_context", strict_shorthand=True)

    return found


def _default_http_get_json(url: str, timeout_s: float) -> tuple[int, dict[str, Any] | None]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": _USER_AGENT,
            "X-GitHub-Api-Version": "2022-11-28",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=float(timeout_s)) as resp:
            status = int(getattr(resp, "status", 200))
            raw = resp.read(2 * 1024 * 1024)
            return status, json.loads(raw.decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as err:
        return int(err.code), None
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError, json.JSONDecodeError):
        return 0, None


def fetch_github_repo_metadata(
    owner: str,
    repo: str,
    *,
    timeout_s: float = 10.0,
    fetcher: Callable[[str, float], tuple[int, dict[str, Any] | None]] | None = None,
) -> dict[str, Any]:
    """Fetch public GitHub REST API repo metadata + README with graceful offline/rate-limit fallback."""
    clean_owner = owner.strip()
    clean_repo = _clean_repo_name(repo)
    full_name = f"{clean_owner}/{clean_repo}"
    repo_url = f"https://github.com/{clean_owner}/{clean_repo}"
    base: dict[str, Any] = {
        "owner": clean_owner,
        "repo": clean_repo,
        "full_name": full_name,
        "repo_url": repo_url,
        "fetched": False,
        "fetch_status": "offline_or_error",
        "description": "",
        "stars": None,
        "forks": None,
        "license": None,
        "language": None,
        "topics": [],
        "homepage": None,
        "default_branch": None,
        "readme_excerpt": "",
    }

    http_get = fetcher or _default_http_get_json
    repo_api_url = f"https://api.github.com/repos/{quote(clean_owner, safe='')}/{quote(clean_repo, safe='')}"
    status, payload = http_get(repo_api_url, timeout_s)

    if status == 404:
        base["fetch_status"] = "not_found"
        return base
    if status in (403, 429):
        base["fetch_status"] = "rate_limited"
        return base
    if status != 200 or not isinstance(payload, dict):
        base["fetch_status"] = "offline_or_error"
        return base

    lic_obj = payload.get("license")
    lic_name = None
    if isinstance(lic_obj, dict):
        lic_name = lic_obj.get("spdx_id") or lic_obj.get("name")
        if lic_name == "NOASSERTION":
            lic_name = lic_obj.get("name") or "Custom"

    topics = [str(t).strip() for t in (payload.get("topics") or []) if str(t).strip()][:12]
    base.update(
        {
            "fetched": True,
            "fetch_status": "ok",
            "full_name": str(payload.get("full_name") or full_name),
            "repo_url": str(payload.get("html_url") or repo_url),
            "description": str(payload.get("description") or "").strip(),
            "stars": payload.get("stargazers_count"),
            "forks": payload.get("forks_count"),
            "license": str(lic_name) if lic_name else None,
            "language": str(payload.get("language")) if payload.get("language") else None,
            "topics": topics,
            "homepage": str(payload.get("homepage") or "").strip() or None,
            "default_branch": str(payload.get("default_branch") or "").strip() or None,
        }
    )

    readme_api_url = f"{repo_api_url}/readme"
    r_status, r_payload = http_get(readme_api_url, timeout_s)
    if r_status == 200 and isinstance(r_payload, dict):
        raw_content = r_payload.get("content")
        encoding = str(r_payload.get("encoding") or "").lower()
        readme_text = ""
        if isinstance(raw_content, str) and raw_content.strip():
            if encoding == "base64":
                try:
                    decoded = base64.b64decode(raw_content, validate=False)
                    readme_text = decoded.decode("utf-8", errors="replace")
                except Exception:
                    readme_text = ""
            else:
                readme_text = raw_content
        if readme_text:
            base["readme_excerpt"] = readme_text[:12000]

    return base


def _validate_loopback_url(ollama_url: str | None) -> str | None:
    if not ollama_url or not isinstance(ollama_url, str):
        return None
    parsed = urlsplit(ollama_url.strip())
    if parsed.scheme.lower() not in ("http", "https"):
        return None
    if (parsed.hostname or "").lower() not in _ALLOWED_LOOPBACK_HOSTS:
        return None
    return ollama_url.strip().rstrip("/")


def _extract_install_commands(readme: str, full_name: str, repo_url: str) -> list[str]:
    cmds: list[str] = []
    seen: set[str] = set()
    for line in (readme or "").splitlines():
        m = _INSTALL_LINE_RE.match(line)
        if m:
            cmd = line.strip().lstrip("$").strip()
            if cmd and cmd not in seen and len(cmd) <= 180:
                seen.add(cmd)
                cmds.append(cmd)
                if len(cmds) >= 4:
                    break
    if not cmds:
        cmds.append(f"git clone {repo_url}.git")
    return cmds


def _extract_first_readme_paragraph(readme: str) -> str:
    if not readme:
        return ""
    in_code = False
    para_lines: list[str] = []
    for raw in readme.splitlines():
        line = raw.strip()
        if line.startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue
        if not line:
            if para_lines:
                break
            continue
        if (
            line.startswith("#")
            or line.startswith("![")
            or line.startswith("[![")
            or line.startswith("<")
            or line.startswith("---")
            or line.startswith("|")
        ):
            continue
        cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", line)
        cleaned = re.sub(r"[*_`]+", "", cleaned).strip()
        if len(cleaned) >= 24:
            para_lines.append(cleaned)
            if sum(len(x) for x in para_lines) >= 260:
                break
    return " ".join(para_lines)[:320].strip()


def _call_ollama_repo_summary(
    meta: dict[str, Any],
    *,
    ollama_url: str,
    model: str,
    keep_alive: str,
    timeout_s: float = 45.0,
) -> dict[str, str] | None:
    prompt = (
        "Summarize this GitHub repository for a developer & AI agent second brain. "
        "Respond with a single JSON object containing exact keys: "
        '"what_it_does" (1-2 crisp sentences), '
        '"install_usage" (concise install/run steps grounded in README), and '
        '"when_agent_should_use" (1-2 sentences explaining when an AI agent or developer should use this repo). '
        "Be strictly factual from the provided metadata and README.\n\n"
        f"Repository: {meta['full_name']} ({meta['repo_url']})\n"
        f"Description: {meta.get('description') or 'n/a'}\n"
        f"Language: {meta.get('language') or 'n/a'} | Stars: {meta.get('stars')} | License: {meta.get('license') or 'n/a'}\n"
        f"Topics: {', '.join(meta.get('topics') or []) or 'n/a'}\n\n"
        f"README excerpt:\n{(meta.get('readme_excerpt') or '')[:4500]}"
    )
    payload = {
        "model": model.strip(),
        "stream": False,
        "think": False,
        "format": "json",
        "keep_alive": keep_alive,
        "options": {"num_predict": 512, "temperature": 0.15},
        "messages": [{"role": "user", "content": prompt}],
    }
    req = urllib.request.Request(
        f"{ollama_url}/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=float(timeout_s)) as resp:
            if getattr(resp, "status", 200) != 200:
                return None
            raw = resp.read(2 * 1024 * 1024)
        parsed = json.loads(raw.decode("utf-8", errors="replace"))
        msg = parsed.get("message") if isinstance(parsed, dict) else None
        content = msg.get("content") if isinstance(msg, dict) else None
        if not isinstance(content, str) or not content.strip():
            return None
        obj = json.loads(content.strip())
        if isinstance(obj, dict) and obj.get("what_it_does"):
            return {
                "what_it_does": str(obj.get("what_it_does") or "").strip(),
                "install_usage": str(obj.get("install_usage") or "").strip(),
                "when_agent_should_use": str(obj.get("when_agent_should_use") or "").strip(),
            }
    except Exception:
        return None
    return None


def summarize_github_repo(
    meta: dict[str, Any],
    *,
    ollama_url: str | None = None,
    model: str = _DEFAULT_SUMMARY_MODEL,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    summarizer: Callable[[dict[str, Any]], dict[str, str] | None] | None = None,
) -> dict[str, Any]:
    """Produce structured summary + Markdown card for a fetched (or offline) GitHub repo."""
    full_name = meta["full_name"]
    repo_url = meta["repo_url"]
    stars = meta.get("stars")
    license_id = meta.get("license") or "Unknown"
    language = meta.get("language") or "Unknown"
    topics = list(meta.get("topics") or [])
    readme = str(meta.get("readme_excerpt") or "")

    llm_summary: dict[str, str] | None = None
    if summarizer is not None:
        try:
            llm_summary = summarizer(meta)
        except Exception:
            llm_summary = None
    elif meta.get("fetched"):
        clean_ollama = _validate_loopback_url(ollama_url)
        if clean_ollama is not None:
            llm_summary = _call_ollama_repo_summary(
                meta, ollama_url=clean_ollama, model=model, keep_alive=keep_alive
            )

    install_cmds = _extract_install_commands(readme, full_name, repo_url)
    fallback_what = (
        meta.get("description")
        or _extract_first_readme_paragraph(readme)
        or (
            f"GitHub repository `{full_name}` referenced in reel "
            f"(metadata fetch status: `{meta.get('fetch_status', 'skipped')}`)."
        )
    )
    fallback_install = "; ".join(f"`{c}`" for c in install_cmds)
    if topics or language != "Unknown":
        domain_hint = ", ".join(topics[:4]) if topics else language
        fallback_agent = (
            f"Use `{full_name}` when a task involves {domain_hint} and benefits from "
            f"reusing an existing {language} implementation rather than building from scratch."
        )
    else:
        fallback_agent = (
            f"Inspect `{full_name}` ({repo_url}) when a workflow matches the pattern demonstrated in the source reel."
        )

    what_it_does = (llm_summary or {}).get("what_it_does") or fallback_what
    install_usage = (llm_summary or {}).get("install_usage") or fallback_install
    when_agent_should_use = (llm_summary or {}).get("when_agent_should_use") or fallback_agent

    stars_str = f"{stars:,}" if isinstance(stars, int) else "n/a"
    summary_lines = [
        f"### [{full_name}]({repo_url})",
        f"- **Stats**: Stars `{stars_str}` | Language `{language}` | License `{license_id}` | Status `{meta.get('fetch_status', 'skipped')}`",
        f"- **What it does**: {what_it_does}",
        f"- **Install & Usage**: {install_usage}",
        f"- **When an agent should use it**: {when_agent_should_use}",
    ]
    if topics:
        summary_lines.append(f"- **Topics**: {', '.join(f'`{t}`' for t in topics[:8])}")

    summary_markdown = "\n".join(summary_lines)
    return {
        **meta,
        "what_it_does": what_it_does,
        "install_usage": install_usage,
        "when_agent_should_use": when_agent_should_use,
        "install_commands": install_cmds,
        "summary_method": "ollama" if llm_summary else "deterministic",
        "summary_markdown": summary_markdown,
    }


def enrich_github_repos(
    text: str,
    *,
    enrich_github: bool = True,
    ollama_url: str | None = None,
    summary_model: str = _DEFAULT_SUMMARY_MODEL,
    keep_alive: str = _DEFAULT_KEEP_ALIVE,
    max_repos: int = 5,
    timeout_s: float = 10.0,
    fetcher: Callable[[str, float], tuple[int, dict[str, Any] | None]] | None = None,
    summarizer: Callable[[dict[str, Any]], dict[str, str] | None] | None = None,
) -> list[dict[str, Any]]:
    """Detect GitHub repos in text and optionally fetch public metadata/README + summarize."""
    detected = extract_github_repos(text, max_repos=max_repos)
    if not detected:
        return []

    enriched: list[dict[str, Any]] = []
    for item in detected:
        if enrich_github:
            meta = fetch_github_repo_metadata(
                item["owner"],
                item["repo"],
                timeout_s=timeout_s,
                fetcher=fetcher,
            )
            meta["source_match"] = item["source_match"]
            # Drop unverified shorthand matches when GitHub confirms 404 not_found
            if meta["fetch_status"] == "not_found" and item["source_match"] != "url":
                continue
        else:
            meta = {
                **item,
                "fetched": False,
                "fetch_status": "skipped",
                "description": "",
                "stars": None,
                "forks": None,
                "license": None,
                "language": None,
                "topics": [],
                "homepage": None,
                "default_branch": None,
                "readme_excerpt": "",
            }
        enriched.append(
            summarize_github_repo(
                meta,
                ollama_url=ollama_url if enrich_github else None,
                model=summary_model,
                keep_alive=keep_alive,
                summarizer=summarizer,
            )
        )
    return enriched


def _safe_repo_card_slug(owner: str, repo: str) -> str:
    raw = f"{owner}-{repo}".lower()
    cleaned = re.sub(r"[^a-z0-9._-]+", "-", raw).strip("._-")
    return cleaned[:100] or "unknown"


def write_repo_cards_to_vault(
    vault: ICMVault,
    workspace: str,
    repos: list[dict[str, Any]],
    *,
    source_reel_filename: str,
    source_reel_id: str,
) -> list[dict[str, Any]]:
    """Write linked ``repo-<owner>-<repo>.md`` cards into workspace ``02-parsed/``."""
    clean_ws = validate_slug(workspace)
    ws_dir = vault._workspace_dir(clean_ws, must_exist=True)
    parsed_dir = _confine_path(ws_dir / "02-parsed", vault.vault_root)
    parsed_dir.mkdir(parents=True, exist_ok=True)

    cards: list[dict[str, Any]] = []
    now = _utc_now()
    for repo in repos:
        owner = str(repo.get("owner") or "").strip()
        name = str(repo.get("repo") or "").strip()
        if not owner or not name:
            continue
        card_slug = _safe_repo_card_slug(owner, name)
        filename = f"repo-{card_slug}.md"
        source_id = f"REPO-{card_slug[:60]}"
        target = _confine_path(parsed_dir / filename, vault.vault_root)

        full_name = str(repo.get("full_name") or f"{owner}/{name}")
        repo_url = str(repo.get("repo_url") or f"https://github.com/{owner}/{name}")
        stars = repo.get("stars")
        license_id = repo.get("license") or "Unknown"
        language = repo.get("language") or "Unknown"
        topics = list(repo.get("topics") or [])
        stars_str = f"{stars:,}" if isinstance(stars, int) else "n/a"

        fm_lines = [
            "---",
            'doc_type: "repo"',
            f'source_id: {_yaml_quote(source_id)}',
            f'workspace: {_yaml_quote(clean_ws)}',
            f'title: {_yaml_quote(full_name)}',
            f'repo_owner: {_yaml_quote(owner)}',
            f'repo_name: {_yaml_quote(name)}',
            f'repo_full_name: {_yaml_quote(full_name)}',
            f'repo_url: {_yaml_quote(repo_url)}',
            f'source_reel: {_yaml_quote(source_reel_filename)}',
            f'source_reel_id: {_yaml_quote(source_reel_id)}',
            f"stars: {int(stars)}" if isinstance(stars, int) else "stars: null",
            f'license: {_yaml_quote(str(license_id))}',
            f'language: {_yaml_quote(str(language))}',
            f'topics: {json.dumps(topics, ensure_ascii=False)}',
            f'fetch_status: {_yaml_quote(str(repo.get("fetch_status") or "skipped"))}',
            f'generated_at: {_yaml_quote(now)}',
            "---",
        ]

        body_lines = [
            f"# GitHub Repository: {full_name}",
            "",
            f"- **Repository URL**: {repo_url}",
            f"- **Source Reel**: `{source_reel_filename}` (`{source_reel_id}`)",
            f"- **Stars**: `{stars_str}` | **Language**: `{language}` | **License**: `{license_id}`",
        ]
        if repo.get("homepage"):
            body_lines.append(f"- **Homepage**: {repo['homepage']}")
        if topics:
            body_lines.append(f"- **Topics**: {', '.join(f'`{t}`' for t in topics)}")

        body_lines.extend(
            [
                "",
                "## What It Does",
                str(repo.get("what_it_does") or ""),
                "",
                "## Install & Usage",
                str(repo.get("install_usage") or ""),
                "",
                "## When an Agent Should Use It",
                str(repo.get("when_agent_should_use") or ""),
                "",
            ]
        )

        card_md = "\n".join(fm_lines) + "\n\n" + "\n".join(body_lines)
        _atomic_write_text(target, card_md)

        cards.append(
            {
                "source_id": source_id,
                "doc_type": "repo",
                "workspace": clean_ws,
                "filename": filename,
                "relative_parsed_path": f"workspaces/{clean_ws}/02-parsed/{filename}",
                "title": full_name,
                "owner": owner,
                "repo": name,
                "full_name": full_name,
                "repo_url": repo_url,
                "source_reel": source_reel_filename,
                "source_reel_id": source_reel_id,
                "stars": stars if isinstance(stars, int) else None,
                "license": str(license_id),
                "language": str(language),
                "topics": topics,
                "fetch_status": str(repo.get("fetch_status") or "skipped"),
                "markdown": card_md,
            }
        )

    vault.refresh_map()
    return cards
