from __future__ import annotations

import hashlib
import json
import os
import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Protocol, runtime_checkable
from uuid import uuid4

from pydantic import BaseModel, ConfigDict

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


class BlobDigestMismatchError(ValueError):
    """Raised when uploaded blob bytes fail expected SHA-256 verification."""


class BlobNotFoundError(FileNotFoundError):
    """Raised when a requested content digest does not exist in CAS."""


class BlobRef(BaseModel):
    model_config = ConfigDict(frozen=True)

    sha256: str
    bytes_size: int
    mime: str


@runtime_checkable
class BlobStore(Protocol):
    async def put_bytes(
        self,
        data: bytes,
        *,
        mime: str,
        expected_sha256: str | None = None,
    ) -> BlobRef: ...

    async def put_stream(
        self,
        chunks: AsyncIterator[bytes],
        *,
        mime: str,
        expected_sha256: str | None = None,
    ) -> BlobRef: ...

    def open_stream(
        self,
        sha256: str,
        *,
        chunk_size: int = 65536,
    ) -> AsyncIterator[bytes]: ...

    async def exists(self, sha256: str) -> bool: ...

    async def stat(self, sha256: str) -> BlobRef: ...


def validate_sha256(digest: str) -> str:
    cleaned = digest.strip().lower()
    if not _SHA256_RE.fullmatch(cleaned):
        raise ValueError(f"Invalid SHA-256 digest: {digest!r}")
    return cleaned


class LocalCasBlobStore:
    """Atomic filesystem content-addressed SHA-256 store (`<root>/<aa>/<bb>/<sha256>`)."""

    def __init__(self, root: Path) -> None:
        self._root = root
        self._tmp_dir = root / ".tmp"

    def _blob_path(self, sha256: str) -> Path:
        valid = validate_sha256(sha256)
        return self._root / valid[:2] / valid[2:4] / valid

    def _meta_path(self, sha256: str) -> Path:
        valid = validate_sha256(sha256)
        return self._root / valid[:2] / valid[2:4] / f"{valid}.meta.json"

    async def put_bytes(
        self,
        data: bytes,
        *,
        mime: str,
        expected_sha256: str | None = None,
    ) -> BlobRef:
        async def _one_chunk() -> AsyncIterator[bytes]:
            yield data

        return await self.put_stream(_one_chunk(), mime=mime, expected_sha256=expected_sha256)

    async def put_stream(
        self,
        chunks: AsyncIterator[bytes],
        *,
        mime: str,
        expected_sha256: str | None = None,
    ) -> BlobRef:
        expected = validate_sha256(expected_sha256) if expected_sha256 is not None else None
        self._tmp_dir.mkdir(parents=True, exist_ok=True)
        tmp_part = self._tmp_dir / f"{uuid4()}.part"

        hasher = hashlib.sha256()
        total_bytes = 0
        try:
            with tmp_part.open("wb") as fh:
                async for chunk in chunks:
                    if not chunk:
                        continue
                    fh.write(chunk)
                    hasher.update(chunk)
                    total_bytes += len(chunk)
                fh.flush()
                os.fsync(fh.fileno())

            digest = hasher.hexdigest()
            if expected is not None and digest != expected:
                raise BlobDigestMismatchError(f"Expected SHA-256 {expected}, computed {digest}")

            dest = self._blob_path(digest)
            meta = self._meta_path(digest)
            dest.parent.mkdir(parents=True, exist_ok=True)

            if dest.exists():
                tmp_part.unlink(missing_ok=True)
            else:
                os.replace(tmp_part, dest)

            if not meta.exists():
                meta_tmp = self._tmp_dir / f"{uuid4()}.meta"
                meta_tmp.write_text(
                    json.dumps({"sha256": digest, "bytes_size": total_bytes, "mime": mime}),
                    encoding="utf-8",
                )
                os.replace(meta_tmp, meta)

            return BlobRef(sha256=digest, bytes_size=total_bytes, mime=mime)
        except Exception:
            tmp_part.unlink(missing_ok=True)
            raise

    async def open_stream(
        self,
        sha256: str,
        *,
        chunk_size: int = 65536,
    ) -> AsyncIterator[bytes]:
        path = self._blob_path(sha256)
        if not path.is_file():
            raise BlobNotFoundError(f"CAS blob not found: {sha256}")
        with path.open("rb") as fh:
            while True:
                buf = fh.read(chunk_size)
                if not buf:
                    break
                yield buf

    async def exists(self, sha256: str) -> bool:
        return self._blob_path(sha256).is_file()

    async def stat(self, sha256: str) -> BlobRef:
        valid = validate_sha256(sha256)
        blob_path = self._blob_path(valid)
        if not blob_path.is_file():
            raise BlobNotFoundError(f"CAS blob not found: {valid}")
        meta_path = self._meta_path(valid)
        if meta_path.is_file():
            data = json.loads(meta_path.read_text(encoding="utf-8"))
            return BlobRef(
                sha256=valid,
                bytes_size=int(data["bytes_size"]),
                mime=str(data["mime"]),
            )
        return BlobRef(
            sha256=valid,
            bytes_size=blob_path.stat().st_size,
            mime="application/octet-stream",
        )
