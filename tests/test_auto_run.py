"""`auto_run`: one auto-switch loop per machine, its record, stop and resume."""
import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from unittest.mock import patch

import pytest

from claude_swap import auto_run, cli
from claude_swap.autoswitch import AutoSwitchEngine, TickOutcome
from claude_swap.exceptions import AutoSwitchRunningError, ConfigError, SwitchError
from claude_swap.locking import FileLock
from claude_swap.settings import AutoSwitchSettings
from tests.test_autoswitch import EngineHarness, _entry_for, _usage7

LOW = {"1": (5, 5), "2": (5, 5), "3": (5, 5)}


@pytest.fixture
def h(temp_home: Path) -> EngineHarness:
    harness = EngineHarness(temp_home)
    harness.seed(1, "a@example.com")
    harness.seed(2, "b@example.com")
    harness.seed(3, "c@example.com")
    harness.make_live("a@example.com", 1)
    return harness


@pytest.fixture
def root(h) -> Path:
    return h.switcher.backup_dir


def _engine(h, chain=None, bars=None, **kwargs) -> AutoSwitchEngine:
    if chain:
        kwargs |= {"sequence": chain, "sequence_bars": bars or tuple({} for _ in chain)}
    return AutoSwitchEngine(
        h.switcher, h.settings, h.events.append, clock=h.clock, **kwargs
    )


def _usage(h, **used):
    values = {**LOW, **{k.lstrip("n"): v for k, v in used.items()}}
    return patch.object(
        h.switcher,
        "usage_entries_by_account",
        return_value={n: _entry_for(_usage7(*v), h.clock.now) for n, v in values.items()},
    )


def _write(root: Path, **changes) -> dict:
    record = {
        "status": "running", "mode": "wave", "host": "cli", "pid": 1, "step": 2,
        "settings": auto_run.settings_record(AutoSwitchSettings(threshold=70)),
        "route": [
            {"number": n, "email": e, "organizationUuid": "", "alias": "", "bars": b}
            for n, e, b in [
                (1, "a@example.com", {"5h": 50.0}),
                (2, "b@example.com", {}),
                (1, "a@example.com", {}),
            ]
        ],
        **changes,
    }
    (root / auto_run.RUN_FILENAME).write_text(json.dumps(record))
    return record


class TestLoop:
    def test_nothing_ever_ran(self, root):
        state = auto_run.status(root)
        assert (state["running"], state["status"], state["resumable"]) == (
            False, "idle", False,
        )

    def test_a_running_loop_is_seen_with_its_route_and_step(self, h, root):
        engine = _engine(h, ("1", "2"), ({"5h": 50.0}, {}))
        seen = []

        def look(_delay):
            seen.append(auto_run.status(root))
            engine.stop()

        with _usage(h), patch.object(engine._wake, "wait", look):
            assert engine.run_loop() == 0

        state = seen[0]
        assert (state["running"], state["status"], state["mode"]) == (True, "running", "wave")
        assert (state["pid"], state["host"], state["step"]) == (os.getpid(), "cli", 1)
        assert [s["email"] for s in state["route"]] == ["a@example.com", "b@example.com"]
        assert state["route"][0]["bars"] == {"5h": 50.0}
        assert state["lastPoll"]["event"] == "poll"

        after = auto_run.status(root)
        assert (after["running"], after["status"], after["resumable"]) == (
            False, "stopped", True,
        )

    def test_a_wave_that_reached_its_end_is_finished(self, h, root):
        with _usage(h):
            _engine(h, ("1",)).run_loop()
        state = auto_run.status(root)
        assert (state["status"], state["resumable"]) == ("finished", False)

    def test_a_second_loop_is_refused(self, h, root, monkeypatch):
        monkeypatch.setattr(auto_run, "START_WAIT_S", 0)
        _write(root)
        held = FileLock(root / auto_run.LOCK_FILENAME)
        assert held.acquire(timeout=0)
        try:
            with pytest.raises(AutoSwitchRunningError, match="--stop"):
                _engine(h).run_loop()
        finally:
            held.release()
        assert json.loads((root / auto_run.RUN_FILENAME).read_text())["pid"] == 1

    def test_a_loop_waits_for_its_predecessor_in_the_same_process(
        self, h, root, monkeypatch
    ):
        monkeypatch.setattr(auto_run, "START_WAIT_S", 0)
        _write(root, pid=os.getpid())
        held = FileLock(root / auto_run.LOCK_FILENAME)
        assert held.acquire(timeout=0)
        threading.Timer(0.2, held.release).start()
        with _usage(h):
            assert _engine(h, ("1",)).run_loop() == 0

    def test_stop_ends_the_wait_for_the_lock(self, h, root):
        _write(root, pid=os.getpid())
        held = FileLock(root / auto_run.LOCK_FILENAME)
        assert held.acquire(timeout=0)
        engine = _engine(h)
        engine.stop()
        try:
            assert engine.run_loop() == 0
        finally:
            held.release()

    def test_a_dry_run_neither_needs_the_lock_nor_writes(self, h, root):
        held = FileLock(root / auto_run.LOCK_FILENAME)
        assert held.acquire(timeout=0)
        try:
            with _usage(h):
                assert _engine(h, ("1",), dry_run=True).run_loop() == 0
        finally:
            held.release()
        assert not (root / auto_run.RUN_FILENAME).exists()

    def test_a_record_that_cannot_be_written_does_not_stop_the_loop(self, h, root):
        with _usage(h), patch.object(
            auto_run, "atomic_write_json", side_effect=OSError("disk full")
        ):
            assert _engine(h, ("1",)).run_loop() == 0
        assert not auto_run.is_running(root)

    def test_a_killed_wave_is_interrupted(self, root):
        _write(root)
        state = auto_run.status(root)
        assert (state["running"], state["status"], state["resumable"]) == (
            False, "interrupted", True,
        )

    @pytest.mark.parametrize("text", ["", "[]", "{not json"])
    def test_a_damaged_record_reads_as_none(self, root, text):
        (root / auto_run.RUN_FILENAME).write_text(text)
        assert auto_run.status(root)["status"] == "idle"


class TestResume:
    def test_the_plan_is_the_wave_that_was_cut(self, h, root):
        _write(root)
        settings, chain, bars, position = auto_run.resume_plan(h.switcher)
        assert settings.threshold == 70
        assert (chain, position) == (("1", "2", "1"), 1)
        assert bars == ({"5h": 50.0}, {}, {})

    def test_a_renumbered_account_is_followed(self, h, root):
        route = _write(root)["route"]
        route[1] |= {"number": 9, "email": "c@example.com"}
        _write(root, route=route)
        assert auto_run.resume_plan(h.switcher)[1] == ("1", "3", "1")

    def test_a_removed_account_ahead_refuses(self, h, root):
        route = _write(root)["route"]
        route[1]["email"] = "gone@example.com"
        _write(root, route=route)
        with pytest.raises(ConfigError, match="gone@example.com"):
            auto_run.resume_plan(h.switcher)

    def test_a_removed_account_already_walked_does_not(self, h, root):
        route = _write(root)["route"]
        route[0]["email"] = "gone@example.com"
        _write(root, route=route)
        assert auto_run.resume_plan(h.switcher)[3] == 1

    @pytest.mark.parametrize("changes", [
        {"status": "finished"}, {"status": "exhausted"}, {"mode": "limits"}, {"route": []},
    ])
    def test_there_may_be_nothing_to_resume(self, h, root, changes):
        _write(root, **changes)
        with pytest.raises(ConfigError, match="no interrupted wave"):
            auto_run.resume_plan(h.switcher)

    @pytest.mark.parametrize("changes", [{"settings": None}, {"route": [1, 2, 3]}])
    def test_a_damaged_plan_is_an_error_not_a_crash(self, h, root, changes):
        _write(root, **changes)
        with pytest.raises(ConfigError, match="damaged"):
            auto_run.resume_plan(h.switcher)

    def test_the_wave_goes_back_to_its_step_not_on_to_a_later_copy(self, h):
        """1 → 2 → 1, cut at step 2 with account 1 logged in by hand since."""
        engine = _engine(h, ("1", "2", "1"), resume_at=1)
        with _usage(h):
            assert engine.tick() is TickOutcome.SWITCHED
        assert h.active_number() == 2
        assert engine._step() == 2

    def test_back_on_its_step_the_wave_walks_on_as_usual(self, h):
        h.make_live("b@example.com", 2)
        engine = _engine(h, ("1", "2", "1"), resume_at=1)
        with _usage(h):
            engine.tick()
        h.make_live("a@example.com", 1)
        with _usage(h):
            engine.tick()
        assert engine._step() == 3


class TestStop:
    def test_nothing_to_stop(self, root):
        assert auto_run.stop(root) is False

    @pytest.mark.parametrize("host, where", [("menubar", "menu bar"), ("tui", "dashboard")])
    def test_an_apps_loop_is_not_killed(self, root, host, where):
        _write(root, host=host)
        with FileLock(root / auto_run.LOCK_FILENAME), \
             patch.object(auto_run.os, "kill") as kill, \
             pytest.raises(SwitchError, match=where):
            auto_run.stop(root)
        kill.assert_not_called()

    @pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
    def test_a_recycled_pid_is_not_killed(self, root):
        _write(root, pid=os.getpid(), processStartedAt=1.0)
        with FileLock(root / auto_run.LOCK_FILENAME), \
             patch.object(auto_run.os, "kill") as kill, \
             pytest.raises(SwitchError, match="could not be identified"):
            auto_run.stop(root)
        kill.assert_not_called()

    @pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
    def test_the_holder_is_ended_and_waited_for(self, root):
        code = (
            "import signal, sys, threading\n"
            "from pathlib import Path\n"
            "from claude_swap.auto_run import AutoRun\n"
            "stop = threading.Event()\n"
            "signal.signal(signal.SIGTERM, lambda *_: stop.set())\n"
            "run = AutoRun(Path(sys.argv[1]), {'host': 'cli', 'mode': 'limits'})\n"
            "run.begin(stop)\n"
            "while not stop.wait(0.05): pass\n"
            "run.end('stopped')\n"
        )
        child = subprocess.Popen([sys.executable, "-c", code, str(root)])
        try:
            deadline = time.monotonic() + 20
            while auto_run.read_record(root).get("pid") != child.pid:
                assert time.monotonic() < deadline and child.poll() is None
                time.sleep(0.05)
            assert auto_run.stop(root) is True
            assert child.wait(timeout=10) == 0
        finally:
            if child.poll() is None:
                child.kill()
        assert auto_run.status(root)["status"] == "stopped"


class TestCommand:
    def _run(self, capsys, *argv) -> tuple[int, str, str]:
        with patch("os.geteuid", return_value=1000, create=True), \
             patch.object(sys, "argv", ["claude-swap", "auto", *argv]), \
             pytest.raises(SystemExit) as excinfo:
            cli.main()
        out = capsys.readouterr()
        return excinfo.value.code, out.out, out.err

    def test_status(self, h, root, capsys):
        _write(root)
        code, out, _ = self._run(capsys, "--status", "--json")
        state = json.loads(out)
        assert (code, state["status"], state["schemaVersion"]) == (0, "interrupted", 1)
        _, out, _ = self._run(capsys, "--status")
        assert "interrupted at step 2/3" in out and "--resume" in out

    def test_stop_with_nothing_running(self, h, capsys):
        code, out, _ = self._run(capsys, "--stop", "--json")
        assert (code, json.loads(out)["stopped"]) == (0, False)

    def test_resume_with_nothing_to_resume(self, h, capsys):
        code, out, _ = self._run(capsys, "--resume", "--json")
        assert (code, json.loads(out)["error"]["type"]) == (1, "ConfigError")

    def test_once_leaves_a_running_loop_alone(self, h, root, capsys):
        with FileLock(root / auto_run.LOCK_FILENAME), \
             patch.object(AutoSwitchEngine, "tick") as tick:
            code, out, _ = self._run(capsys, "--once", "--json")
        assert code == TickOutcome.NO_ACTION.value
        assert json.loads(out.splitlines()[-1])["reason"] == "loop-running"
        tick.assert_not_called()

    @pytest.mark.parametrize("argv", [
        ("--status", "--stop"), ("--status", "--once"),
        ("--stop", "--threshold", "80"), ("--resume", "--seq", "1", "2"),
        ("--stop", "--dry-run"),
    ])
    def test_verbs_take_no_loop_options(self, capsys, argv):
        assert self._run(capsys, *argv)[0] == 2

    @pytest.mark.skipif(not hasattr(signal, "SIGHUP"), reason="POSIX signals")
    @pytest.mark.parametrize("before, handled", [
        (signal.SIG_DFL, True), (signal.SIG_IGN, False),
    ])
    def test_a_closing_terminal_ends_the_loop_unless_told_to_outlive_it(
        self, h, capsys, before, handled
    ):
        kept = signal.getsignal(signal.SIGHUP), signal.getsignal(signal.SIGTERM)
        signal.signal(signal.SIGHUP, before)
        try:
            with patch.object(AutoSwitchEngine, "run_loop", return_value=0):
                self._run(capsys)
            assert callable(signal.getsignal(signal.SIGHUP)) is handled
        finally:
            signal.signal(signal.SIGHUP, kept[0])
            signal.signal(signal.SIGTERM, kept[1])
