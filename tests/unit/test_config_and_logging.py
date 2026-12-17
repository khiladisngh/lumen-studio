from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

from lumen_studio.infra.config import load_settings
from lumen_studio.infra.logging import configure_logging, get_logger


def test_settings_fails_closed_without_database_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LUMEN_DATABASE_URL", raising=False)
    monkeypatch.setenv("LUMEN_JWT_SECRET", "dev-only-secret-min-32-chars-xxxxxxxx")
    with pytest.raises(ValidationError):
        load_settings()


def test_settings_fails_closed_without_or_short_jwt_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(
        "LUMEN_DATABASE_URL",
        "postgresql+psycopg://lumen_dev:secret@127.0.0.1:5432/lumen_studio_test",
    )
    monkeypatch.delenv("LUMEN_JWT_SECRET", raising=False)
    with pytest.raises(ValidationError):
        load_settings()

    monkeypatch.setenv("LUMEN_JWT_SECRET", "too-short")
    with pytest.raises(ValidationError):
        load_settings()


def test_settings_loads_valid_env_and_redacts_secrets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(
        "LUMEN_DATABASE_URL",
        "postgresql+psycopg://lumen_dev:db-secret-pass@127.0.0.1:5432/lumen_studio_test",
    )
    monkeypatch.setenv("LUMEN_JWT_SECRET", "super-secret-jwt-key-minimum-32-bytes!!")
    settings = load_settings()
    assert settings.environment == "dev"
    assert "db-secret-pass" not in repr(settings)
    assert "super-secret-jwt-key-minimum-32-bytes!!" not in repr(settings)
    assert "super-secret-jwt-key-minimum-32-bytes!!" not in settings.model_dump_json()


def test_structlog_emits_correlation_id_redacts_secrets_and_rejects_empty_error(
    capsys: pytest.CaptureFixture[str],
) -> None:
    configure_logging("INFO")
    log = get_logger("test").bind(correlation_id="corr-123")
    with pytest.raises(ValueError, match="error detail must be non-empty"):
        log.error("")
    with pytest.raises(ValueError, match="error detail must be non-empty"):
        log.error("db_ping_failed", detail="")

    log.error("db_ping_failed", detail="timeout", jwt_secret="super-secret-value")
    out = capsys.readouterr().out.strip()
    record = json.loads(out)
    assert record["correlation_id"] == "corr-123"
    assert record["detail"] == "timeout"
    assert record["jwt_secret"] == "***REDACTED***"
    assert "super-secret-value" not in out


def test_tach_blocks_domain_importing_infra(tmp_path: Path) -> None:
    repo_root = Path(__file__).resolve().parents[2]
    tach_exe = Path(sys.executable).with_name("tach.exe")
    if not tach_exe.exists():
        tach_exe = Path(sys.executable).with_name("tach")

    # 1. Live repo firewall must stay green.
    live_res = subprocess.run(
        [str(tach_exe), "check"],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=False,
    )
    assert live_res.returncode == 0, live_res.stdout + live_res.stderr

    # 2. Isolated copy introducing domain -> infra violation MUST fail closed.
    src_root = tmp_path / "src"
    (src_root / "lumen_studio" / "domain").mkdir(parents=True)
    (src_root / "lumen_studio" / "infra").mkdir(parents=True)
    (src_root / "lumen_studio" / "__init__.py").write_text("", encoding="utf-8")
    (src_root / "lumen_studio" / "infra" / "__init__.py").write_text("", encoding="utf-8")
    (src_root / "lumen_studio" / "infra" / "db.py").write_text("X = 1\n", encoding="utf-8")
    (src_root / "lumen_studio" / "domain" / "__init__.py").write_text(
        "from lumen_studio.infra.db import X\n",
        encoding="utf-8",
    )
    (tmp_path / "tach.toml").write_text(
        (
            'source_roots = ["src"]\n'
            "forbid_circular_dependencies = true\n"
            "[[modules]]\n"
            'path = "lumen_studio.domain"\n'
            "depends_on = []\n"
            "[[modules]]\n"
            'path = "lumen_studio.infra"\n'
            'depends_on = ["lumen_studio.domain"]\n'
        ),
        encoding="utf-8",
    )
    bad_res = subprocess.run(
        [str(tach_exe), "check"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad_res.returncode != 0
