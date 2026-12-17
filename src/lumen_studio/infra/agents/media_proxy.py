from __future__ import annotations

import shutil
import subprocess
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from types import TracebackType
from typing import Protocol

from lumen_studio.domain.types import DomainError

MAX_INLINE_MEDIA_BUDGET_BYTES = 16 * 1024 * 1024
SAFETY_OVERHEAD_BYTES = 256 * 1024
VIDEO_EXTENSIONS = frozenset({".mp4", ".mov", ".mkv", ".webm", ".m4v"})


class MediaBudgetExceededError(DomainError):
    """Raised fail-closed when combined media attachments cannot fit within inline cap."""


class VideoTranscoder(Protocol):
    """Pluggable proxy transcoder returning path to compressed proxy video."""

    def __call__(self, src: Path, dst: Path, *, target_bytes: int) -> Path: ...


@dataclass(frozen=True)
class MediaProxyPlan:
    """Resolved attachment bundle guaranteed <= inline budget bytes."""

    attachments: list[Path]
    original_total_bytes: int
    final_total_bytes: int
    proxied: bool
    temp_dir: Path | None = None

    def cleanup(self) -> None:
        if self.temp_dir is not None:
            shutil.rmtree(self.temp_dir, ignore_errors=True)

    def __enter__(self) -> MediaProxyPlan:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_val: BaseException | None,
        exc_tb: TracebackType | None,
    ) -> None:
        _ = (exc_type, exc_val, exc_tb)
        self.cleanup()


def probe_duration_seconds(video_path: Path, *, ffprobe_bin: str | None = None) -> float:
    """Probe media container duration in seconds, falling back cleanly if unavailable."""
    ffprobe = ffprobe_bin or shutil.which("ffprobe")
    if ffprobe is None:
        return 30.0
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=nw=1:nk=1",
        str(video_path),
    ]
    proc = subprocess.run(  # noqa: S603
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdin=subprocess.DEVNULL,
        timeout=15,
        check=False,
    )
    if proc.returncode != 0:
        return 30.0
    try:
        parsed = float(proc.stdout.strip())
    except ValueError:
        return 30.0
    return max(1.0, parsed)


def ffmpeg_transcode_720p_proxy(
    src: Path,
    dst: Path,
    *,
    target_bytes: int,
    ffmpeg_bin: str | None = None,
    ffprobe_bin: str | None = None,
) -> Path:
    """Transcode video master into temporary <=720p H.264/AAC review proxy."""
    ffmpeg = ffmpeg_bin or shutil.which("ffmpeg")
    if ffmpeg is None:
        raise MediaBudgetExceededError("ffmpeg executable not found on PATH for media proxy")

    duration_s = probe_duration_seconds(src, ffprobe_bin=ffprobe_bin)
    audio_bps = 64_000
    video_bps = max(120_000, int((target_bytes * 8) / duration_s) - audio_bps)

    dst.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(src),
        "-vf",
        "scale=-2:'min(720,ih)'",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-b:v",
        str(video_bps),
        "-maxrate",
        str(video_bps),
        "-bufsize",
        str(video_bps * 2),
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-movflags",
        "+faststart",
        str(dst),
    ]
    proc = subprocess.run(  # noqa: S603
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdin=subprocess.DEVNULL,
        timeout=180,
        check=False,
    )
    if proc.returncode != 0 or not dst.is_file():
        detail = (proc.stderr or proc.stdout or "").strip()[-240:]
        raise MediaBudgetExceededError(
            f"ffmpeg proxy transcode failed for {src.name} (exit {proc.returncode}): {detail}"
        )
    return dst


def measure_attachments(attachments: Sequence[Path]) -> list[tuple[Path, int]]:
    """Verify every attached file exists and measure byte sizes across media + refs."""
    measured: list[tuple[Path, int]] = []
    for raw_path in attachments:
        path = Path(raw_path)
        if not path.is_file():
            raise FileNotFoundError(f"Attached media or reference file not found: {path}")
        measured.append((path, path.stat().st_size))
    return measured


def prepare_total_budget_media_proxy(
    attachments: Sequence[Path],
    *,
    budget_bytes: int = MAX_INLINE_MEDIA_BUDGET_BYTES,
    work_dir: Path | None = None,
    transcoder: VideoTranscoder | None = None,
) -> MediaProxyPlan:
    """Ensure sum(all_attachments) <= budget_bytes by transcoding temporary 720p video proxies."""
    if budget_bytes < 1:
        raise ValueError("budget_bytes must be >= 1")

    measured = measure_attachments(attachments)
    original_total = sum(size for _, size in measured)
    if original_total <= budget_bytes:
        return MediaProxyPlan(
            attachments=[path for path, _ in measured],
            original_total_bytes=original_total,
            final_total_bytes=original_total,
            proxied=False,
            temp_dir=None,
        )

    video_indices = {
        idx for idx, (path, _) in enumerate(measured) if path.suffix.lower() in VIDEO_EXTENSIONS
    }
    non_video_bytes = sum(
        size for idx, (_, size) in enumerate(measured) if idx not in video_indices
    )
    video_budget = budget_bytes - non_video_bytes - SAFETY_OVERHEAD_BYTES

    if not video_indices or video_budget < 256 * 1024:
        raise MediaBudgetExceededError(
            f"Combined attachments ({original_total} B) exceed budget ({budget_bytes} B) and "
            "cannot fit without compressible video headroom"
        )

    active_transcoder = transcoder or ffmpeg_transcode_720p_proxy
    created_temp = work_dir is None
    temp_root = (
        Path(tempfile.mkdtemp(prefix="lumen-media-proxy-")) if work_dir is None else Path(work_dir)
    )
    temp_root.mkdir(parents=True, exist_ok=True)

    total_video_bytes = sum(measured[idx][1] for idx in video_indices)
    resolved_paths: list[Path] = []
    try:
        for idx, (src_path, orig_size) in enumerate(measured):
            if idx not in video_indices:
                resolved_paths.append(src_path)
                continue
            share = orig_size / total_video_bytes if total_video_bytes > 0 else 1.0
            target_bytes = max(128 * 1024, int(video_budget * share))
            dst_path = temp_root / f"proxy_{idx:02d}_{src_path.stem}.mp4"
            proxy_path = active_transcoder(src_path, dst_path, target_bytes=target_bytes)
            resolved_paths.append(proxy_path)

        final_total = sum(path.stat().st_size for path in resolved_paths)
        if final_total > budget_bytes:
            raise MediaBudgetExceededError(
                f"Proxied attachments ({final_total} B) still exceed inline budget "
                f"({budget_bytes} B)"
            )
    except Exception:
        if created_temp:
            shutil.rmtree(temp_root, ignore_errors=True)
        raise

    return MediaProxyPlan(
        attachments=resolved_paths,
        original_total_bytes=original_total,
        final_total_bytes=final_total,
        proxied=True,
        temp_dir=temp_root if created_temp else None,
    )
