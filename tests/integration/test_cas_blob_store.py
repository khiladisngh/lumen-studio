from __future__ import annotations

import hashlib
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from lumen_studio.infra.storage.cas import (
    BlobDigestMismatchError,
    BlobNotFoundError,
    LocalCasBlobStore,
)


async def _chunk_gen(payload: bytes, chunk_size: int = 7) -> AsyncIterator[bytes]:
    for idx in range(0, len(payload), chunk_size):
        yield payload[idx : idx + chunk_size]


@pytest.mark.asyncio
async def test_cas_deduplicates_identical_upload_without_error(tmp_path: Path) -> None:
    store = LocalCasBlobStore(tmp_path / "cas")
    data = b"lumen-studio-immutable-frame-bytes-v1"
    expected_sha = hashlib.sha256(data).hexdigest()

    first = await store.put_bytes(data, mime="image/png", expected_sha256=expected_sha)
    second = await store.put_stream(_chunk_gen(data), mime="image/png")

    assert first.sha256 == expected_sha
    assert second.sha256 == expected_sha
    assert first.bytes_size == len(data)
    assert second.bytes_size == len(data)
    assert await store.exists(expected_sha) is True


@pytest.mark.asyncio
async def test_cas_rejects_corrupt_digest_mismatch(tmp_path: Path) -> None:
    store = LocalCasBlobStore(tmp_path / "cas")
    data = b"actual-bytes"
    wrong_sha = "0" * 64

    with pytest.raises(BlobDigestMismatchError):
        await store.put_bytes(data, mime="application/octet-stream", expected_sha256=wrong_sha)

    assert await store.exists(wrong_sha) is False
    # Temp directory must stay clean after failed write.
    tmp_dir = tmp_path / "cas" / ".tmp"
    assert not tmp_dir.exists() or list(tmp_dir.iterdir()) == []


@pytest.mark.asyncio
async def test_cas_streams_roundtrip_and_stat(tmp_path: Path) -> None:
    store = LocalCasBlobStore(tmp_path / "cas")
    payload = b"0123456789abcdef" * 100
    ref = await store.put_stream(_chunk_gen(payload, chunk_size=64), mime="video/mp4")

    stat_ref = await store.stat(ref.sha256)
    assert stat_ref == ref

    chunks = [chunk async for chunk in store.open_stream(ref.sha256, chunk_size=128)]
    assert b"".join(chunks) == payload

    with pytest.raises(BlobNotFoundError):
        await store.stat("f" * 64)

    with pytest.raises(ValueError, match="SHA-256"):
        await store.exists("../etc/passwd")
