from __future__ import annotations

from collections.abc import Sequence
from graphlib import CycleError, TopologicalSorter

from pydantic import BaseModel, ConfigDict, Field, field_validator

from lumen_studio.domain.types import RecipeValidationError, StudioRole


class StudioRevisionSpec(BaseModel):
    """Immutable Studio workflow configuration snapshot and typed I/O product contract."""

    model_config = ConfigDict(frozen=True)

    studio_slug: str = Field(min_length=1, pattern=r"^[a-z0-9][a-z0-9_-]*$")
    rev_num: int = Field(ge=1)
    studio_role: StudioRole
    consumes_products: list[str] = Field(default_factory=list)
    produces_products: list[str] = Field(min_length=1)
    config_json: dict[str, object] = Field(default_factory=dict)

    @field_validator("consumes_products", "produces_products")
    @classmethod
    def _validate_products(cls, items: list[str]) -> list[str]:
        for item in items:
            if not item or not item.strip():
                raise ValueError("product identifier must be non-empty")
        return items


class RecipeStepSpec(BaseModel):
    """One bound Studio step inside a multi-studio production recipe."""

    model_config = ConfigDict(frozen=True)

    step_key: str = Field(min_length=1, pattern=r"^[a-z0-9][a-z0-9_-]*$")
    revision: StudioRevisionSpec
    depends_on: list[str] = Field(default_factory=list)
    overrides: dict[str, object] = Field(default_factory=dict)


def validate_multi_studio_recipe(
    steps: Sequence[RecipeStepSpec],
    *,
    client_inputs: set[str] | frozenset[str] = frozenset(),
) -> list[RecipeStepSpec]:
    """Validate DAG acyclicity and product satisfaction across composed Studio steps."""
    if not steps:
        raise RecipeValidationError("Multi-studio recipe must contain at least one step")

    by_key: dict[str, RecipeStepSpec] = {}
    for step in steps:
        if step.step_key in by_key:
            raise RecipeValidationError(f"Duplicate recipe step_key: {step.step_key!r}")
        by_key[step.step_key] = step

    sorter: TopologicalSorter[str] = TopologicalSorter()
    for step in steps:
        for dep in step.depends_on:
            if dep == step.step_key:
                raise RecipeValidationError(
                    f"cycle detected: step {step.step_key!r} depends on itself"
                )
            if dep not in by_key:
                raise RecipeValidationError(
                    f"Step {step.step_key!r} references unknown dependency {dep!r}"
                )
        sorter.add(step.step_key, *step.depends_on)

    try:
        ordered_keys = list(sorter.static_order())
    except CycleError as exc:
        raise RecipeValidationError(f"cycle detected in multi-studio recipe: {exc}") from exc

    available_products: set[str] = set(client_inputs)
    ordered_steps: list[RecipeStepSpec] = []
    for key in ordered_keys:
        step = by_key[key]
        missing = [
            prod for prod in step.revision.consumes_products if prod not in available_products
        ]
        if missing:
            raise RecipeValidationError(
                f"Step {step.step_key!r} missing required input product(s): {', '.join(missing)}"
            )
        available_products.update(step.revision.produces_products)
        ordered_steps.append(step)

    return ordered_steps
