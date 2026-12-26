#!/usr/bin/env python3
"""Publish captured desk state to the GitHub Pages branch automatically.

Runs on the local desk server after /api/state saves. Uses a dedicated git
checkout of gh-pages under backend/data/gh-pages-publish so the user's working
tree is never modified. GitHub credentials come from GITHUB_TOKEN or the macOS
keychain; tokens are never returned through the HTTP API or written to logs.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

REPO_URL = "https://github.com/dvskips-pixel/phone-system.git"
BRANCH = "gh-pages"
GIT_NAME = "Spectrum Credit Desk"
GIT_EMAIL = "desk@spectrum.co.ke"


def _git_executable() -> str | None:
    candidates = [
        os.environ.get("GIT_EXECUTABLE"),
        "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
        shutil.which("git"),
        "/usr/bin/git",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def _github_token() -> str | None:
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if token:
        return token
    git = _git_executable()
    if git:
        try:
            result = subprocess.run(
                [git, "credential", "fill"],
                input="protocol=https\nhost=github.com\n",
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            for line in result.stdout.splitlines():
                if line.startswith("password="):
                    value = line.split("=", 1)[1].strip()
                    if value:
                        return value
        except (OSError, subprocess.SubprocessError):
            pass
    if shutil.which("security"):
        try:
            result = subprocess.run(
                ["security", "find-internet-password", "-s", "github.com", "-w"],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
            if result.returncode == 0 and result.stdout.strip():
                return result.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            pass
    return None


def _clean_secret(text: str, token: str | None) -> str:
    if token:
        text = text.replace(token, "***")
    return text.replace(f"dvskips-pixel:{token}", "dvskips-pixel:***") if token else text


class GitHubPublisher:
    def __init__(self, state_file: Path, checkout_dir: Path, delay: float = 1.5) -> None:
        self.state_file = state_file
        self.checkout_dir = checkout_dir
        self.delay = delay
        self.lock = threading.Lock()
        self.timer: threading.Timer | None = None
        self.status: dict = {"state": "idle", "message": "Not published yet", "at": None, "commit": None}
        self._cancel = threading.Event()

    def schedule(self) -> None:
        """Debounce saves and publish in a background thread."""
        with self.lock:
            if self.timer:
                self.timer.cancel()
            self.status = {**self.status, "state": "pending", "message": "Waiting to push captured data to GitHub…"}
            self.timer = threading.Timer(self.delay, self._run_worker)
            self.timer.daemon = True
            self.timer.start()

    def _run_worker(self) -> None:
        worker = threading.Thread(target=self.publish, name="github-publish", daemon=True)
        worker.start()

    def get_status(self) -> dict:
        with self.lock:
            return dict(self.status)

    def publish(self) -> dict:
        token = _github_token()
        git = _git_executable()
        if not git:
            return self._set_status("error", "Git executable not found")
        if not token:
            return self._set_status("error", "GitHub credentials not found (set GITHUB_TOKEN or macOS keychain)")
        if not self.state_file.is_file():
            return self._set_status("error", "No captured state file to publish")

        auth_url = f"https://dvskips-pixel:{token}@github.com/dvskips-pixel/phone-system.git"
        try:
            self._set_status("publishing", "Pushing captured data to GitHub…")
            checkout = self.checkout_dir
            git_base = [git, "-c", "user.name=" + GIT_NAME, "-c", "user.email=" + GIT_EMAIL]

            if (checkout / ".git").is_dir():
                self._run(git_base + ["fetch", "origin", BRANCH], token, cwd=checkout)
                self._run(git_base + ["reset", "--hard", "origin/" + BRANCH], token, cwd=checkout)
            else:
                checkout.parent.mkdir(parents=True, exist_ok=True)
                self._run(git_base + ["clone", "--branch", BRANCH, "--single-branch", auth_url, str(checkout)], token)

            data_dir = checkout / "data"
            data_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(self.state_file, data_dir / "seed-state.json")

            local_attachments = self.state_file.parent / "attachments"
            if local_attachments.is_dir():
                target_attachments = data_dir / "attachments"
                target_attachments.mkdir(parents=True, exist_ok=True)
                for item in local_attachments.iterdir():
                    if item.is_file():
                        shutil.copy2(item, target_attachments / item.name)

            self._run(git_base + ["add", "-A", "data"], token, cwd=checkout)
            diff = self._run(git_base + ["status", "--porcelain", "data"], token, cwd=checkout)
            if not diff.strip():
                return self._set_status("ok", "GitHub is already up to date")

            stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
            self._run(git_base + ["commit", "-m", f"Sync captured desk state ({stamp})"], token, cwd=checkout)
            self._run(git_base + ["push", "origin", f"HEAD:{BRANCH}"], token, cwd=checkout)
            commit = self._run([git, "rev-parse", "--short", "HEAD"], token, cwd=checkout).strip()
            return self._set_status("ok", "Captured data pushed to GitHub Pages", commit=commit)
        except Exception as error:
            message = _clean_secret(str(error), token).strip() or "GitHub push failed"
            return self._set_status("error", message[:300])

    def _run(self, args: list[str], token: str | None, cwd: Path | None = None) -> str:
        env = dict(os.environ)
        env["GIT_TERMINAL_PROMPT"] = "0"
        result = subprocess.run(
            args,
            cwd=str(cwd) if cwd else None,
            env=env,
            capture_output=True,
            text=True,
            timeout=90,
            check=False,
        )
        if result.returncode != 0:
            detail = _clean_secret((result.stderr or result.stdout or "").strip(), token)
            raise RuntimeError(detail.splitlines()[-1] if detail else f"git {' '.join(args[:2])} failed")
        return result.stdout

    def _set_status(self, state: str, message: str, commit: str | None = None) -> dict:
        with self.lock:
            self.status = {
                "state": state,
                "message": message,
                "at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
                "commit": commit,
            }
            return dict(self.status)


if __name__ == "__main__":
    import json

    root = Path(__file__).resolve().parent
    publisher = GitHubPublisher(root / "data" / "seed-state.json", root / "data" / "gh-pages-publish")
    print(json.dumps(publisher.publish()))
