"""Isolated per-task working directory with timeout, bounded log capture and guaranteed cleanup."""

from __future__ import annotations

import contextlib
import os
import re
import signal
import subprocess
import sys
import tempfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

_SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_REAP_TIMEOUT_S = 10.0


def _kill_tree(proc: subprocess.Popen[bytes]) -> None:
    """Kill the command and every descendant so none keeps the sandbox dir open."""
    if sys.platform == "win32":
        taskkill = Path(os.environ["SYSTEMROOT"]) / "System32" / "taskkill.exe"
        subprocess.run(  # noqa: S603
            [str(taskkill), "/F", "/T", "/PID", str(proc.pid)],
            capture_output=True,
            check=False,
            timeout=_REAP_TIMEOUT_S,
        )
    else:
        os.killpg(proc.pid, signal.SIGKILL)
    proc.wait(timeout=_REAP_TIMEOUT_S)


def safe_name(name: str) -> str:
    """Accept only flat file names, so inputs and outputs can never escape the sandbox."""
    if _SAFE_NAME_RE.fullmatch(name) is None or ".." in name:
        raise ValueError(f"Unsafe sandbox file name: {name!r}")
    return name


@dataclass(frozen=True)
class SandboxResult:
    returncode: int | None
    timed_out: bool
    stdout: str
    stderr: str
    outputs: dict[str, bytes]

    @property
    def succeeded(self) -> bool:
        return self.returncode == 0 and not self.timed_out


class TaskSandbox:
    """Runs one command in a fresh temp dir: inputs in `in/`, artifacts collected from `out/`."""

    def __init__(
        self,
        *,
        timeout_s: float = 3600.0,
        max_log_bytes: int = 16 * 1024,
        max_output_bytes: int = 512 * 1024 * 1024,
    ) -> None:
        if timeout_s <= 0 or max_log_bytes <= 0 or max_output_bytes <= 0:
            raise ValueError("Sandbox limits must be positive")
        self._timeout_s = timeout_s
        self._max_log_bytes = max_log_bytes
        self._max_output_bytes = max_output_bytes

    def run(self, argv: Sequence[str], *, inputs: Mapping[str, bytes]) -> SandboxResult:
        if not argv:
            raise ValueError("Sandbox command must not be empty")
        with tempfile.TemporaryDirectory(prefix="lumen-task-") as tmp:
            root = Path(tmp)
            in_dir, out_dir = root / "in", root / "out"
            in_dir.mkdir()
            out_dir.mkdir()
            for name, data in inputs.items():
                (in_dir / safe_name(name)).write_bytes(data)

            stdout_log, stderr_log = root / "stdout.log", root / "stderr.log"
            with stdout_log.open("wb") as out_fh, stderr_log.open("wb") as err_fh:
                # argv comes from the node's local command table, never from the server.
                proc = subprocess.Popen(  # noqa: S603
                    list(argv),
                    cwd=root,
                    stdin=subprocess.DEVNULL,
                    stdout=out_fh,
                    stderr=err_fh,
                    start_new_session=True,
                )
                returncode: int | None = None
                try:
                    with contextlib.suppress(subprocess.TimeoutExpired):
                        returncode = proc.wait(timeout=self._timeout_s)
                finally:
                    if proc.poll() is None:
                        _kill_tree(proc)
                timed_out = returncode is None

            return SandboxResult(
                returncode=returncode,
                timed_out=timed_out,
                stdout=self._tail(stdout_log),
                stderr=self._tail(stderr_log),
                outputs=self._collect(out_dir) if returncode == 0 else {},
            )

    def _tail(self, path: Path) -> str:
        with path.open("rb") as fh:
            size = fh.seek(0, 2)
            fh.seek(max(0, size - self._max_log_bytes))
            return fh.read().decode("utf-8", errors="replace")

    def _collect(self, out_dir: Path) -> dict[str, bytes]:
        files = sorted(path for path in out_dir.iterdir() if path.is_file())
        total = sum(path.stat().st_size for path in files)
        if total > self._max_output_bytes:
            raise ValueError(f"Task outputs total {total} bytes, over {self._max_output_bytes}")
        return {safe_name(path.name): path.read_bytes() for path in files}
