"""Tool-pack provisioning: verify declared binaries and credentials before advertising them."""

from __future__ import annotations

import os
import shutil
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass

from pydantic import BaseModel, ConfigDict

from lumen_studio.domain.types import ToolPackState

Which = Callable[[str], str | None]


class ToolPack(BaseModel):
    """A bundle of local binaries that unlocks farm capabilities once verified."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    binaries: tuple[str, ...] = ()
    auth_env: tuple[str, ...] = ()
    capabilities: tuple[str, ...] = ()
    install_hint: str = ""


@dataclass(frozen=True)
class ToolPackReport:
    name: str
    state: ToolPackState
    hint: str = ""


class Provisioner:
    """Checks every pack (`PROVISIONING` until checked) through injectable probe hooks."""

    def __init__(
        self,
        packs: Sequence[ToolPack],
        *,
        which: Which = shutil.which,
        environ: Mapping[str, str] = os.environ,
    ) -> None:
        self._packs = tuple(packs)
        self._which = which
        self._environ = environ
        self.reports = {
            pack.name: ToolPackReport(pack.name, ToolPackState.PROVISIONING) for pack in packs
        }

    def provision(self) -> dict[str, ToolPackReport]:
        for pack in self._packs:
            self.reports[pack.name] = self._check(pack)
        return dict(self.reports)

    def ready_capabilities(self) -> frozenset[str]:
        return frozenset(
            capability
            for pack in self._packs
            if self.reports[pack.name].state == ToolPackState.READY
            for capability in pack.capabilities
        )

    def _check(self, pack: ToolPack) -> ToolPackReport:
        try:
            missing = [binary for binary in pack.binaries if self._which(binary) is None]
        except OSError as exc:
            return ToolPackReport(
                pack.name, ToolPackState.ERROR, f"Binary probe failed ({exc}); check PATH access"
            )
        if missing:
            hint = f"Missing {', '.join(missing)} on PATH"
            if pack.install_hint:
                hint = f"{hint}: {pack.install_hint}"
            return ToolPackReport(pack.name, ToolPackState.NEEDS_PREREQ, hint)
        unset = [name for name in pack.auth_env if not self._environ.get(name)]
        if unset:
            return ToolPackReport(
                pack.name, ToolPackState.NEEDS_AUTH, f"Set {', '.join(unset)} for {pack.name}"
            )
        return ToolPackReport(pack.name, ToolPackState.READY)
