from __future__ import annotations

import hashlib
import json
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from lumen_studio.domain.agents import GateVerdict
from lumen_studio.domain.types import (
    GateRejectedError,
    JudgeScope,
    VerdictOutcome,
    assert_clean_public_text,
)


class DeliverableAssetRef(BaseModel):
    """Content-addressed asset pointer inside an Order deliverable."""

    model_config = ConfigDict(frozen=True)

    slot_role: str = Field(min_length=1)
    asset_version_id: UUID
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class DeliverableSpec(BaseModel):
    """Immutable packaged deliverable bundle returned to commissioning clients."""

    model_config = ConfigDict(frozen=True)

    title: str = Field(min_length=1)
    caption: str = ""
    assets: list[DeliverableAssetRef] = Field(min_length=1)


def compute_deliverable_digest(deliverable: DeliverableSpec) -> str:
    """Compute a deterministic SHA-256 content digest for deliverable identity."""
    canonical_payload = {
        "title": deliverable.title,
        "caption": deliverable.caption,
        "assets": [
            {
                "slot_role": asset.slot_role,
                "asset_version_id": str(asset.asset_version_id),
                "sha256": asset.sha256,
            }
            for asset in sorted(deliverable.assets, key=lambda item: item.slot_role)
        ],
    }
    encoded = json.dumps(canonical_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def compute_delta_qa_scope(
    prev_deliverable: DeliverableSpec | None,
    next_deliverable: DeliverableSpec,
) -> JudgeScope:
    """Select minimal safe QA scope when only cover or slide subsets changed."""
    if prev_deliverable is None:
        return JudgeScope.FULL
    if (
        prev_deliverable.title != next_deliverable.title
        or prev_deliverable.caption != next_deliverable.caption
    ):
        return JudgeScope.FULL

    prev_map = {item.slot_role: item.sha256 for item in prev_deliverable.assets}
    next_map = {item.slot_role: item.sha256 for item in next_deliverable.assets}
    changed_roles = {
        role
        for role in (prev_map.keys() | next_map.keys())
        if prev_map.get(role) != next_map.get(role)
    }
    if not changed_roles:
        return JudgeScope.COVER_ONLY
    if changed_roles <= {"cover", "thumbnail", "cover_9x16", "cover_16x9"}:
        return JudgeScope.COVER_ONLY
    if all(role.startswith("slide_") for role in changed_roles):
        return JudgeScope.SLIDES_DELTA
    return JudgeScope.FULL


def verify_deliverable_qa_gate(deliverable: DeliverableSpec, verdict: GateVerdict) -> str:
    """Verify clean copy and exact digest match with a passing GateVerdict."""
    assert_clean_public_text(deliverable.title, field="title")
    assert_clean_public_text(deliverable.caption, field="caption")

    digest = compute_deliverable_digest(deliverable)
    if verdict.outcome != VerdictOutcome.PASS:
        raise GateRejectedError(f"Deliverable QA verdict is not passing: {verdict.outcome.value}")
    if verdict.package_digest_sha256 != digest:
        raise GateRejectedError(
            "Deliverable content digest does not match audited QA verdict digest"
        )
    return digest
