from __future__ import annotations

import json
from pathlib import Path
from uuid import UUID, uuid4

from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from typer.testing import CliRunner

from lumen_studio.domain.orders import (
    DeliverableAssetRef,
    DeliverableSpec,
    compute_deliverable_digest,
)
from lumen_studio.domain.types import HumanGateScope, JudgeLayer, JudgeScope, VerdictOutcome
from lumen_studio.infra.auth.tokens import TokenService
from lumen_studio.infra.config import Settings
from lumen_studio.infra.db.models import QaVerdictRow
from lumen_studio.surfaces.cli.main import app as cli_app


def _cli_env(settings: Settings) -> dict[str, str]:
    return {
        "LUMEN_DATABASE_URL": settings.database_url.get_secret_value(),
        "LUMEN_JWT_SECRET": settings.jwt_secret.get_secret_value(),
        "LUMEN_ENVIRONMENT": "test",
    }


def test_cli_studio_and_order_lifecycle_end_to_end(
    clean_pg19: Settings,
    tmp_path: Path,
) -> None:
    tokens = TokenService(clean_pg19.jwt_secret.get_secret_value())
    human_token = tokens.issue_human_token(
        "gishant",
        scopes=["studios:write", HumanGateScope.APPROVE_SPEND.value],
    )
    agent_token = tokens.issue_agent_token(
        "showrunner",
        scopes=["orders:write", "studios:write"],
    )
    env = _cli_env(clean_pg19)
    runner = CliRunner()

    studio_spec = tmp_path / "studio.json"
    studio_spec.write_text(
        json.dumps(
            {
                "slug": "cli-explainer",
                "display_name": "CLI Explainer Studio",
                "engine_plugin": "faceless-explainer",
                "studio_role": "turnkey",
                "initial_revision": {
                    "studio_slug": "cli-explainer",
                    "rev_num": 1,
                    "studio_role": "turnkey",
                    "consumes_products": ["brief"],
                    "produces_products": ["final_package"],
                },
            }
        ),
        encoding="utf-8",
    )

    create_res = runner.invoke(
        cli_app,
        ["studios", "create", "--token", human_token, "--spec-file", str(studio_spec)],
        env=env,
    )
    assert create_res.exit_code == 0, create_res.output
    created_studio = json.loads(create_res.stdout)
    assert created_studio["slug"] == "cli-explainer"
    assert created_studio["studio_role"] == "turnkey"

    revise_res = runner.invoke(
        cli_app,
        [
            "studios",
            "revise",
            "cli-explainer",
            "--token",
            human_token,
            "--spec-json",
            json.dumps(
                {
                    "changelog": "Require brand kit input",
                    "revision": {
                        "rev_num": 2,
                        "studio_role": "turnkey",
                        "consumes_products": ["brief", "brand_kit"],
                        "produces_products": ["final_package"],
                    },
                }
            ),
        ],
        env=env,
    )
    assert revise_res.exit_code == 0, revise_res.output
    revised = json.loads(revise_res.stdout)
    assert revised["rev_num"] == 2
    assert revised["consumes_products"] == ["brief", "brand_kit"]

    list_res = runner.invoke(cli_app, ["studios", "list"], env=env)
    assert list_res.exit_code == 0, list_res.output
    listed = json.loads(list_res.stdout)
    assert len(listed) == 1
    assert listed[0]["slug"] == "cli-explainer"
    assert listed[0]["active_revision_id"] is not None

    submit_res = runner.invoke(
        cli_app,
        [
            "orders",
            "submit",
            "--token",
            agent_token,
            "--spec-json",
            json.dumps(
                {
                    "idempotency_key": "cli-order-001",
                    "client_id": "lumen-social",
                    "external_ref": "slot-cli-1",
                    "client_inputs": ["brief", "brand_kit"],
                    "requires_paid_spend": True,
                    "max_usd": "1.25",
                    "steps": [
                        {
                            "step_key": "cli-step",
                            "studio_slug": "cli-explainer",
                            "required_capabilities": ["cpu"],
                            "slot_cost": {"cpu": 1},
                        }
                    ],
                }
            ),
        ],
        env=env,
    )
    assert submit_res.exit_code == 0, submit_res.output
    order = json.loads(submit_res.stdout)
    order_id = order["id"]
    assert order["status"] == "waiting_spend_approval"

    get_res = runner.invoke(cli_app, ["orders", "get", order_id], env=env)
    assert get_res.exit_code == 0, get_res.output
    assert json.loads(get_res.stdout)["status"] == "waiting_spend_approval"

    approve_res = runner.invoke(
        cli_app,
        [
            "orders",
            "approve-spend",
            order_id,
            "--approved",
            "--token",
            human_token,
            "--note",
            "Approved for canary",
        ],
        env=env,
    )
    assert approve_res.exit_code == 0, approve_res.output
    approved = json.loads(approve_res.stdout)
    assert approved["status"] == "queued"
    assert approved["spend_approved_by_actor"] == "gishant"

    rework_res = runner.invoke(
        cli_app,
        [
            "orders",
            "rework",
            order_id,
            "--step",
            "cli-step",
            "--note",
            "Tighten opening 2s hook",
            "--idempotency-key",
            "cli-rw-001",
            "--token",
            agent_token,
        ],
        env=env,
    )
    assert rework_res.exit_code == 0, rework_res.output
    rewound = json.loads(rework_res.stdout)
    assert len(rewound["rewound_task_ids"]) == 1

    after_rework = runner.invoke(cli_app, ["orders", "get", order_id], env=env)
    assert after_rework.exit_code == 0, after_rework.output
    assert json.loads(after_rework.stdout)["status"] == "reworking"


def test_cli_deliver_enforces_qa_verdict_hash_gate(
    clean_pg19: Settings,
) -> None:
    tokens = TokenService(clean_pg19.jwt_secret.get_secret_value())
    human_token = tokens.issue_human_token("gishant", scopes=["studios:write"])
    agent_token = tokens.issue_agent_token("showrunner", scopes=["orders:write"])
    env = _cli_env(clean_pg19)
    runner = CliRunner()

    studio_res = runner.invoke(
        cli_app,
        [
            "studios",
            "create",
            "--token",
            human_token,
            "--spec-json",
            json.dumps(
                {
                    "slug": "deliver-studio",
                    "display_name": "Deliver Studio",
                    "engine_plugin": "faceless-explainer",
                    "studio_role": "turnkey",
                    "initial_revision": {
                        "studio_slug": "deliver-studio",
                        "rev_num": 1,
                        "studio_role": "turnkey",
                        "consumes_products": ["brief"],
                        "produces_products": ["final_package"],
                    },
                }
            ),
        ],
        env=env,
    )
    assert studio_res.exit_code == 0, studio_res.output

    submit_res = runner.invoke(
        cli_app,
        [
            "orders",
            "submit",
            "--token",
            agent_token,
            "--spec-json",
            json.dumps(
                {
                    "idempotency_key": "cli-deliver-001",
                    "client_id": "lumen-social",
                    "client_inputs": ["brief"],
                    "steps": [
                        {
                            "step_key": "render",
                            "studio_slug": "deliver-studio",
                            "required_capabilities": ["cpu"],
                            "slot_cost": {"cpu": 1},
                        }
                    ],
                }
            ),
        ],
        env=env,
    )
    assert submit_res.exit_code == 0, submit_res.output
    order_id = UUID(json.loads(submit_res.stdout)["id"])

    asset_id = uuid4()
    sha = "b" * 64
    pkg = DeliverableSpec(
        title="Clean Macro Breakdown",
        caption="Zero-attribution verified copy",
        assets=[DeliverableAssetRef(slot_role="video_9x16", asset_version_id=asset_id, sha256=sha)],
    )
    exact_digest = compute_deliverable_digest(pkg)

    qa_id = uuid4()
    sync_engine = create_engine(clean_pg19.database_url.get_secret_value())
    try:
        with Session(sync_engine) as session, session.begin():
            session.add(
                QaVerdictRow(
                    id=qa_id,
                    order_id=order_id,
                    package_digest_sha256=exact_digest,
                    layer=JudgeLayer.L3_MULTIMODAL.value,
                    scope=JudgeScope.FULL.value,
                    verdict=VerdictOutcome.PASS.value,
                )
            )
    finally:
        sync_engine.dispose()

    bad_deliver = runner.invoke(
        cli_app,
        [
            "orders",
            "deliver",
            str(order_id),
            "--token",
            agent_token,
            "--spec-json",
            json.dumps(
                {
                    "title": "Tampered Title",
                    "caption": pkg.caption,
                    "assets": [
                        {
                            "slot_role": "video_9x16",
                            "asset_version_id": str(asset_id),
                            "sha256": sha,
                        }
                    ],
                    "qa_verdict_id": str(qa_id),
                }
            ),
        ],
        env=env,
    )
    assert bad_deliver.exit_code != 0

    good_deliver = runner.invoke(
        cli_app,
        [
            "orders",
            "deliver",
            str(order_id),
            "--token",
            agent_token,
            "--spec-json",
            json.dumps(
                {
                    "title": pkg.title,
                    "caption": pkg.caption,
                    "assets": [
                        {
                            "slot_role": "video_9x16",
                            "asset_version_id": str(asset_id),
                            "sha256": sha,
                        }
                    ],
                    "qa_verdict_id": str(qa_id),
                    "cost_receipt": {"total_usd": "0.00"},
                }
            ),
        ],
        env=env,
    )
    assert good_deliver.exit_code == 0, good_deliver.output
    delivered = json.loads(good_deliver.stdout)
    assert delivered["version_num"] == 1
    assert delivered["content_digest_sha256"] == exact_digest

    order_check = runner.invoke(cli_app, ["orders", "get", str(order_id)], env=env)
    assert order_check.exit_code == 0, order_check.output
    assert json.loads(order_check.stdout)["status"] == "delivered"


def test_cli_farm_gate_and_status_roundtrip(clean_pg19: Settings) -> None:
    tokens = TokenService(clean_pg19.jwt_secret.get_secret_value())
    human_token = tokens.issue_human_token("gishant", scopes=["farm:write"])
    env = _cli_env(clean_pg19)
    runner = CliRunner()

    pause_res = runner.invoke(
        cli_app,
        [
            "farm",
            "gate",
            "gpu",
            "--paused",
            "--reason",
            "WAF cooldown",
            "--paused-until",
            "2026-12-17T18:00:00+00:00",
            "--token",
            human_token,
        ],
        env=env,
    )
    assert pause_res.exit_code == 0, pause_res.output
    paused_payload = json.loads(pause_res.stdout)
    assert paused_payload["paused"] is True
    assert paused_payload["capability"] == "gpu"

    status_paused = runner.invoke(cli_app, ["farm", "status"], env=env)
    assert status_paused.exit_code == 0, status_paused.output
    status_data = json.loads(status_paused.stdout)
    assert len(status_data["resource_gates"]) == 1
    assert status_data["resource_gates"][0]["capability"] == "gpu"
    assert status_data["resource_gates"][0]["reason"] == "WAF cooldown"
    assert status_data["resource_gates"][0]["paused_until"] is not None

    resume_res = runner.invoke(
        cli_app,
        [
            "farm",
            "gate",
            "gpu",
            "--resumed",
            "--reason",
            "Recovered",
            "--token",
            human_token,
        ],
        env=env,
    )
    assert resume_res.exit_code == 0, resume_res.output
    assert json.loads(resume_res.stdout)["paused"] is False

    status_resumed = runner.invoke(cli_app, ["farm", "status"], env=env)
    assert status_resumed.exit_code == 0, status_resumed.output
    resumed_gates = json.loads(status_resumed.stdout)["resource_gates"]
    assert resumed_gates == []
