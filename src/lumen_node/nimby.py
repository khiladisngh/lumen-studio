"""NIMBY ("not in my back yard") watcher that yields a workstation back to its human."""

from __future__ import annotations

import sys
from typing import Protocol

from pydantic import BaseModel, ConfigDict, Field, field_validator

from lumen_studio.domain.types import WorkerStatus, require_strict_bool


class NimbyProbe(Protocol):
    """Read-only view of local user activity."""

    def idle_seconds(self) -> float: ...

    def running_processes(self) -> frozenset[str]: ...


class NimbyPolicy(BaseModel):
    """When the human counts as present: recent input or any blocking executable running."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    idle_threshold_s: float = Field(default=300.0, gt=0)
    blocking_processes: frozenset[str] = frozenset()

    @field_validator("blocking_processes")
    @classmethod
    def _lowercase(cls, value: frozenset[str]) -> frozenset[str]:
        return frozenset(name.strip().lower() for name in value if name.strip())


class NimbyWatcher:
    """Maps user activity to `AWAKE`, `DRAINING` (task in flight) or `NIMBY_LOCKED`."""

    def __init__(self, probe: NimbyProbe, policy: NimbyPolicy) -> None:
        self._probe = probe
        self._policy = policy
        self.status = WorkerStatus.AWAKE

    def user_active(self) -> bool:
        if self._probe.idle_seconds() < self._policy.idle_threshold_s:
            return True
        blocking = self._policy.blocking_processes
        return bool(blocking) and not blocking.isdisjoint(self._probe.running_processes())

    def poll(self, *, task_in_flight: bool) -> WorkerStatus:
        in_flight = require_strict_bool(task_in_flight, field="task_in_flight")
        if not self.user_active():
            self.status = WorkerStatus.AWAKE
        elif in_flight:
            self.status = WorkerStatus.DRAINING
        else:
            self.status = WorkerStatus.NIMBY_LOCKED
        return self.status


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    _TH32CS_SNAPPROCESS = 0x00000002
    _INVALID_HANDLE = wintypes.HANDLE(-1).value

    class _LastInputInfo(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]

    class _ProcessEntry32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", wintypes.LONG),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", wintypes.WCHAR * wintypes.MAX_PATH),
        ]

    class WindowsNimbyProbe:
        """Win32 probes for the interactive session: input idle time and executable names."""

        def __init__(self) -> None:
            self._user32 = ctypes.WinDLL("user32", use_last_error=True)
            self._kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            entry_ptr = ctypes.POINTER(_ProcessEntry32W)
            self._user32.GetLastInputInfo.argtypes = [ctypes.POINTER(_LastInputInfo)]
            self._user32.GetLastInputInfo.restype = wintypes.BOOL
            self._kernel32.GetTickCount.restype = wintypes.DWORD
            self._kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
            self._kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
            self._kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, entry_ptr]
            self._kernel32.Process32FirstW.restype = wintypes.BOOL
            self._kernel32.Process32NextW.argtypes = [wintypes.HANDLE, entry_ptr]
            self._kernel32.Process32NextW.restype = wintypes.BOOL
            self._kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            self._kernel32.CloseHandle.restype = wintypes.BOOL

        def idle_seconds(self) -> float:
            info = _LastInputInfo(cbSize=ctypes.sizeof(_LastInputInfo))
            if not self._user32.GetLastInputInfo(ctypes.byref(info)):
                raise ctypes.WinError(ctypes.get_last_error())
            elapsed_ms = (self._kernel32.GetTickCount() - info.dwTime) & 0xFFFFFFFF
            return elapsed_ms / 1000.0

        def running_processes(self) -> frozenset[str]:
            snapshot = self._kernel32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
            if snapshot is None or snapshot == _INVALID_HANDLE:
                raise ctypes.WinError(ctypes.get_last_error())
            try:
                entry = _ProcessEntry32W(dwSize=ctypes.sizeof(_ProcessEntry32W))
                names: set[str] = set()
                found = self._kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
                while found:
                    names.add(str(entry.szExeFile).lower())
                    found = self._kernel32.Process32NextW(snapshot, ctypes.byref(entry))
                return frozenset(names)
            finally:
                self._kernel32.CloseHandle(snapshot)


def default_probe() -> NimbyProbe | None:
    """The platform's activity probe; `None` where NIMBY does not apply (headless hosts)."""
    if sys.platform == "win32":
        return WindowsNimbyProbe()
    return None
