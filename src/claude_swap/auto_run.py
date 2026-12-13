"""The auto-switch loop as one process among others: who runs it, where it is.

``AutoSwitchEngine.run_loop`` holds ``.autoswitch_run.lock`` for as long as it
lives and writes ``autoswitch_run.json`` as it goes. The lock is the authority on
whether a loop is running: the OS drops it however the process ends. The file says
which loop it is, and after a kill or a reboot it is what is left to resume from.

A frontend reads this through ``cswap auto --status``; ``--stop`` and ``--resume``
act on it.
"""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
import threading
import time
from dataclasses import asdict, fields
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING

from claude_swap import process_detection
from claude_swap.exceptions import AutoSwitchRunningError, ConfigError, SwitchError
from claude_swap.json_output import SCHEMA_VERSION
from claude_swap.locking import FileLock
from claude_swap.settings import AutoSwitchSettings, atomic_write_json

if TYPE_CHECKING:
    from claude_swap.switcher import ClaudeAccountSwitcher

_logger = logging.getLogger("claude-swap")

RUN_FILENAME = "autoswitch_run.json"
LOCK_FILENAME = ".autoswitch_run.lock"

# ``is_running`` answers by taking the lock for an instant, so a starting loop
# waits out a probe before it reads a held lock as another loop.
START_WAIT_S = 2.0
# A frontend that restarts its engine starts the new loop while the old one may
# still be finishing a tick.
HANDOVER_WAIT_S = 30.0
STOP_WAIT_S = 30.0

# Hosts whose loop is a thread of an app: ending the process would end the app.
_APP_HOSTS = {
    "menubar": "the menu bar app; turn auto-switch off in its menu",
    "tui": "the cswap dashboard; leave its auto-switch screen",
}


def _now_iso() -> str:
    return (
        datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    )


def _lock(root: Path) -> FileLock:
    return FileLock(root / LOCK_FILENAME)


def read_record(root: Path) -> dict:
    """The last loop's record, or {} when there is none to read."""
    try:
        data = json.loads((root / RUN_FILENAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def is_running(root: Path) -> bool:
    """Whether any process is running the loop."""
    if not (root / LOCK_FILENAME).exists():
        return False
    lock = _lock(root)
    if not lock.acquire(timeout=0):
        return True
    lock.release()
    return False


def _resumable(record: dict, status: str) -> bool:
    route = record.get("route")
    return (
        record.get("mode") == "wave"
        and status in ("interrupted", "stopped")
        and isinstance(route, list)
        and (record.get("step") or 0) < len(route)
    )


def status(root: Path) -> dict:
    """The ``cswap auto --status --json`` payload."""
    running = is_running(root)
    record = read_record(root)
    state = record.get("status")
    if running:
        state = "running"
    elif state == "running":
        # Nothing holds the lock, so whatever wrote this never got to say it ended.
        state = "interrupted"
    elif not state:
        state = "idle"
    return {
        **record,
        "schemaVersion": SCHEMA_VERSION,
        "running": running,
        "status": state,
        "resumable": _resumable(record, state),
    }


def _busy_message(record: dict) -> str:
    host = record.get("host")
    if host in _APP_HOSTS:
        return f"Auto-switch is already running in {_APP_HOSTS[host]}"
    return "Auto-switch is already running; stop it with `cswap auto --stop`"


class AutoRun:
    """One loop's hold on the lock, and its record."""

    def __init__(self, root: Path, record: dict):
        self._root = root
        self._record = record
        self._lock = _lock(root)
        self._write_failed = False

    def begin(self, stop: threading.Event) -> bool:
        """Take the lock. False when ``stop`` was set while waiting for it."""
        started = time.monotonic()
        while not self._lock.acquire(timeout=0):
            if stop.is_set():
                return False
            holder = read_record(self._root)
            own = holder.get("pid") == os.getpid()
            if time.monotonic() - started > (HANDOVER_WAIT_S if own else START_WAIT_S):
                raise AutoSwitchRunningError(_busy_message(holder))
            stop.wait(0.05)
        pid = os.getpid()
        now = _now_iso()
        self._record = {
            "schemaVersion": SCHEMA_VERSION,
            "status": "running",
            "pid": pid,
            "processStartedAt": process_detection.process_started_at(pid),
            "startedAt": now,
            "updatedAt": now,
            **self._record,
        }
        self._write()
        return True

    def update(self, **changes: object) -> None:
        self._record.update(changes, updatedAt=_now_iso())
        self._write()

    def end(self, state: str) -> None:
        self.update(status=state, endedAt=_now_iso())
        self._lock.release()

    def _write(self) -> None:
        # The record is for whoever is watching; failing to write it must not
        # stop the switching.
        try:
            atomic_write_json(self._root / RUN_FILENAME, self._record)
            self._write_failed = False
        except OSError as e:
            if not self._write_failed:
                _logger.warning("Could not record the auto-switch state: %s", e)
            self._write_failed = True


def describe_route(
    switcher: "ClaudeAccountSwitcher",
    chain: tuple[str, ...],
    bars: tuple[dict[str, float], ...],
) -> list[dict]:
    """The chain as the record keeps it: by identity, since slots can be renumbered."""
    route = []
    for num, own in zip(chain, bars):
        identity = switcher.account_identity(num)
        route.append({
            "number": int(num),
            "email": identity["email"],
            "organizationUuid": identity["organizationUuid"],
            "alias": switcher.account_alias(num),
            "bars": dict(own),
        })
    return route


def settings_record(settings: AutoSwitchSettings) -> dict:
    return asdict(settings)


def stop(root: Path, timeout: float = STOP_WAIT_S) -> bool:
    """End the running loop and wait for it. False when none was running."""
    if not is_running(root):
        return False
    record = read_record(root)
    host = record.get("host")
    if host in _APP_HOSTS:
        raise SwitchError(f"Auto-switch runs in {_APP_HOSTS[host]}")
    if sys.platform == "win32":
        raise SwitchError(
            "cswap auto --stop is not available on Windows; press Ctrl-C in the "
            "terminal that runs it"
        )
    pid = record.get("pid")
    recorded = record.get("processStartedAt")
    # The record could be an earlier loop's, and its pid someone else's by now.
    if (
        record.get("status") != "running"
        or not isinstance(pid, int)
        or recorded is None
        or process_detection.process_started_at(pid) != recorded
    ):
        raise SwitchError(
            "Auto-switch is running, but its process could not be identified; "
            "stop it in the terminal that runs it"
        )
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass  # it ended by itself in between
    except OSError as e:
        raise SwitchError(f"Could not stop auto-switch (pid {pid}): {e}") from e
    deadline = time.monotonic() + timeout
    while is_running(root):
        if time.monotonic() > deadline:
            raise SwitchError(f"Auto-switch (pid {pid}) did not stop in {timeout:.0f}s")
        time.sleep(0.1)
    return True


def resume_plan(
    switcher: "ClaudeAccountSwitcher",
) -> tuple[AutoSwitchSettings, tuple[str, ...], tuple[dict[str, float], ...], int]:
    """``(settings, chain, bars, position)`` of the wave to go on with.

    The accounts still ahead are looked up by identity: a slot renumbered since
    is followed, and a removed account refuses the whole resume, because a wave
    shortened without a word is not the one that was started.
    """
    root = switcher.backup_dir
    state = status(root)
    if state["running"]:
        raise AutoSwitchRunningError(_busy_message(state))
    if not state["resumable"]:
        raise ConfigError("There is no interrupted wave to resume")
    position = (state.get("step") or 0) - 1
    slots = {
        (who["email"], who["organizationUuid"]): num
        for num in switcher.account_policies()
        for who in [switcher.account_identity(num)]
    }
    chain: list[str] = []
    bars: list[dict[str, float]] = []
    try:
        for index, step in enumerate(state["route"]):
            num = slots.get((step["email"], step["organizationUuid"]))
            if num is None:
                if index >= position:
                    raise ConfigError(
                        f"Cannot resume the wave: {step['email']} is no longer managed"
                    )
                num = str(step["number"])
            chain.append(num)
            bars.append({k: float(v) for k, v in step["bars"].items()})
        known = {f.name for f in fields(AutoSwitchSettings)}
        settings = AutoSwitchSettings(
            **{k: v for k, v in state["settings"].items() if k in known}
        )
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        raise ConfigError("The interrupted wave's record is damaged") from e
    return settings, tuple(chain), tuple(bars), position
