"""The v5 archive's three kinds of JSON file, the manifest, an image's label
file and the sensors file: their shapes, and parsing them under every format
rule.

Every model forbids unknown keys and validates strictly. An unknown key is
refused, not dropped: a reader that dropped it would save a newer archive
shorter than it arrived (FORMAT.md § Strictness). Strict, because a JSON
``"1"`` is not a number and ``true`` is not one either.
"""

from __future__ import annotations

import json
from itertools import pairwise
from typing import Annotated, Any, Final, Literal, TypeVar

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)
from pydantic_core import ErrorDetails, PydanticCustomError

from .data import SCALE_TO_RATIO
from .errors import FormatRule, R49Error

MANIFEST_VERSION: Final = 5
"""The format version this package reads. Anything else is refused on the
version alone, and nothing here converts an older version."""

VALID_SCALES: Final[tuple[str, ...]] = tuple(SCALE_TO_RATIO)
"""Every valid scale name, in the order ``data.json`` defines them."""


def stays_in_archive(filename: str) -> bool:
    """Whether ``filename`` is one ``manifest/filename`` lets through: no segment is
    empty, ``.`` or ``..``, which also refuses a leading ``/``. Only a whole segment
    climbs: ``frame..jpg`` goes nowhere."""
    return not any(segment in ("", ".", "..") for segment in filename.split("/"))


def is_reference_name(name: str) -> bool:
    """Whether ``name`` is one the manifest's ``reference`` may hold: a file at
    the archive's root, so one segment that is not empty, ``.`` or ``..``, and
    not a name ending in ``.json``, which is a label file's."""
    return stays_in_archive(name) and "/" not in name and not name.endswith(".json")


def _whole(value: object) -> object:
    # JSON has numbers, not integers: `1920.0` is the integer 1920, as it is
    # to the TypeScript package. A float with a fraction stays a float and
    # fails the strict int.
    if type(value) is float and value.is_integer():
        return int(value)
    return value


def _known_scale(value: str) -> str:
    if value not in SCALE_TO_RATIO:
        raise ValueError(f"unknown scale {value!r}: one of {', '.join(VALID_SCALES)}")
    return value


_Integer = Annotated[int, BeforeValidator(_whole)]
_NonEmpty = Annotated[str, Field(min_length=1)]
Scale = Annotated[str, AfterValidator(_known_scale)]
"""A scale name: one of :data:`VALID_SCALES`."""


class _Strict(BaseModel):
    # allow_inf_nan: JSON can spell `1e999`, which parses to infinity, and no
    # field of the format can hold it (rails49/occupancy#190).
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False, frozen=True)

    @field_validator("*", mode="before")
    @classmethod
    def _no_null(cls, value: object) -> object:
        # No field of the format holds null. An optional key is absent, never
        # null, so a None here was written as `null`, not defaulted.
        if value is None:
            raise ValueError("null is not a value any field holds; leave the key out instead")
        return value


class Point(_Strict):
    """An image position, in pixels: ``x`` to the right, ``y`` down."""

    x: float
    y: float


class WorldPoint(_Strict):
    """A layout position in mm; ``z`` is the height above layout zero."""

    x: float
    y: float
    z: float


class ReferencePoint(_Strict):
    """A feature given both as an image position and as a layout position."""

    px: Point
    world: WorldPoint


class Calibration(_Strict):
    """The reference points that fix a layout's DPT."""

    points: list[ReferencePoint] = []
    camera_height_mm: float | None = Field(default=None, gt=0)
    """The camera height above layout zero, in mm; None when absent."""
    reference_height_mm: float | None = None
    """The reference height in mm; None when absent, which reads as 0."""


def _unique_ids(kind: str, items: list[Sensor] | list[CarLabel]) -> None:
    ids = [item.id for item in items]
    if len(set(ids)) != len(ids):
        raise PydanticCustomError(
            "duplicate_id",
            "duplicate {kind} id: ids must be unique within their collection",
            {"kind": kind},
        )


class Sensor(_Strict):
    """A point on the layout where occupancy must be reported."""

    id: _NonEmpty
    x: float
    y: float
    name: str | None = None


class TrackNode(_Strict):
    """A point on a track's line and the direction the track runs there."""

    x: float
    y: float
    heading: float
    """Radians, atan2(dy, dx) in image pixels, pointing the way the nodes run."""


class Click(_Strict):
    """A point a person marked on the middle of a track, in an editor."""

    x: float
    y: float
    straight: bool = False
    """The gap from this click to the next one is straight."""


class Track(_Strict):
    """The stored line along the middle of a pair of rails, as nodes in order."""

    nodes: list[TrackNode] = Field(min_length=2)
    clicks: list[Click] = []
    """The editor's input, in track order; other readers ignore it."""

    @field_validator("nodes")
    @classmethod
    def _no_coincident_neighbours(cls, nodes: list[TrackNode]) -> list[TrackNode]:
        if any((a.x, a.y) == (b.x, b.y) for a, b in pairwise(nodes)):
            raise PydanticCustomError(
                "coincident_nodes",
                "two consecutive track nodes coincide: every segment needs a length",
            )
        return nodes

    @field_validator("clicks")
    @classmethod
    def _no_straight_last_click(cls, clicks: list[Click]) -> list[Click]:
        if clicks and clicks[-1].straight:
            raise PydanticCustomError(
                "straight_last_click",
                "the last click is marked straight: no gap starts there",
            )
        return clicks


class ExclusionZone(_Strict):
    """A closed polygon in the reference image where the picture is not used for
    training."""

    points: list[Point]
    """The polygon's points, in order; the last joins the first."""

    @field_validator("points")
    @classmethod
    def _at_least_three(cls, points: list[Point]) -> list[Point]:
        if len(points) < 3:
            raise PydanticCustomError(
                "exclusion_zone", "an exclusion zone needs at least three points"
            )
        return points


Provenance = Literal["human", "proposed", "corrected"]
"""How a car label came to exist."""


class CarLabel(_Strict):
    """One car: its class, its span and its provenance.

    ``class`` is a Python keyword, so the field is ``class_``; the key in the
    manifest is ``class``.
    """

    id: _NonEmpty
    class_: str = Field(alias="class")
    p0: Point
    p1: Point
    provenance: Provenance
    proposed_by: str | None = None
    """The proposing model's version; None exactly when ``provenance`` is human."""

    @model_validator(mode="after")
    def _proposed_by_follows_provenance(self) -> CarLabel:
        if self.provenance == "human":
            if "proposed_by" in self.model_fields_set:
                raise PydanticCustomError("provenance", "proposed_by is forbidden on human")
        elif not self.proposed_by:
            raise PydanticCustomError(
                "provenance",
                "proposed_by is required and non-empty on {provenance}",
                {"provenance": self.provenance},
            )
        return self


class CheckedPoint(Point):
    """A checked point: where a person said the labels are right, and why the
    model was wrong when they said so."""

    reason: str | None = None
    """Any string; None when absent. The list in ``data.json`` is a corpus rule."""


class LabelFile(_Strict):
    """An image's label file: the cars labeled in it."""

    labeled_complete: bool = False
    labels: list[CarLabel] = []
    checked: list[CheckedPoint] = []
    """Checked points: where a person asserted, after a model disagreed, that the
    labels are right."""

    @field_validator("labels")
    @classmethod
    def _unique_label_ids(cls, labels: list[CarLabel]) -> list[CarLabel]:
        _unique_ids("label", labels)
        return labels


class Image(LabelFile):
    """One image of an archive: its path from the archive's root, and its label
    file's content."""

    filename: str


class Block(_Strict):
    """A stretch of track between two sensors: those whose ids are
    ``<name>.A`` and ``<name>.B``."""

    name: _NonEmpty


class SensorsFile(_Strict):
    """``sensors.json``: the layout's sensors and blocks."""

    sensors: list[Sensor]
    blocks: list[Block] = []

    @field_validator("sensors")
    @classmethod
    def _unique_sensor_ids(cls, sensors: list[Sensor]) -> list[Sensor]:
        _unique_ids("sensor", sensors)
        return sensors

    @model_validator(mode="after")
    def _blocks_hold(self) -> SensorsFile:
        ids = {sensor.id for sensor in self.sensors}
        names = [block.name for block in self.blocks]
        if len(set(names)) != len(names) or any(
            f"{name}.A" not in ids or f"{name}.B" not in ids for name in names
        ):
            raise PydanticCustomError(
                "block",
                "a block's sensor <name>.A or <name>.B is not in the sensors file, "
                "or two blocks share a name",
            )
        return self


class Layout(_Strict):
    """The layout the camera sees."""

    name: str | None = None
    description: str | None = None
    contact: str | None = None
    scale: Scale
    calibration: Calibration = Field(default_factory=Calibration)
    tracks: list[Track] = []
    exclusion_zones: list[ExclusionZone] = []


class Resolution(_Strict):
    """The frame every image position is in."""

    width: _Integer
    height: _Integer


class Camera(_Strict):
    """The camera the images were taken with."""

    resolution: Resolution
    model: str | None = None


class Manifest(_Strict):
    """A parsed, validated v5 manifest. Absent optional keys read as FORMAT.md
    says; ``model_fields_set`` tells which were present."""

    version: _Integer
    id: _NonEmpty
    layout: Layout
    camera: Camera
    reference: str
    """The reference image's filename, at the archive's root."""

    @field_validator("reference")
    @classmethod
    def _at_root(cls, reference: str) -> str:
        if not is_reference_name(reference):
            raise PydanticCustomError(
                "filename",
                "reference {reference!r} is not one filename at the archive's root, "
                "or ends in .json",
                {"reference": reference},
            )
        return reference


_M = TypeVar("_M", bound=BaseModel)


def parse_manifest(data: bytes) -> Manifest:
    """Parse ``manifest.json`` bytes: UTF-8, then JSON, then the version, then
    everything else, each refusal under its own rule id.

    A bare manifest is exempt from ``archive/no-manifest`` and the image rules.
    :func:`r49.load` applies the first, and
    :meth:`r49.R49Archive.image_mismatches` reports the image rules.

    :raises R49Error: ``manifest/not-json``, ``manifest/version``,
        ``manifest/unknown-key``, ``manifest/filename``, ``manifest/exclusion-zone``
        or ``manifest/schema``.
    """
    value = _json(data, "manifest.json")
    # A JSON value that is not an object has no version 5.
    if not isinstance(value, dict):
        value = {}
    manifest: dict[str, Any] = value  # pyright: ignore[reportUnknownVariableType]
    _assert_version(manifest)
    return _validate(Manifest, manifest, "manifest.json")


def parse_label_file(data: bytes, name: str) -> LabelFile:
    """Parse an image's label file, ``name``, as :func:`parse_manifest` parses a
    manifest, with no version.

    :raises R49Error: ``manifest/not-json``, ``manifest/unknown-key``,
        ``manifest/provenance``, ``manifest/duplicate-id`` or ``manifest/schema``.
    """
    return _validate(LabelFile, _json(data, name), name)


def parse_sensors_file(data: bytes) -> SensorsFile:
    """Parse ``sensors.json`` as :func:`parse_manifest` parses a manifest, with no
    version.

    :raises R49Error: ``manifest/not-json``, ``manifest/unknown-key``,
        ``manifest/duplicate-id``, ``manifest/block`` or ``manifest/schema``.
    """
    return _validate(SensorsFile, _json(data, "sensors.json"), "sensors.json")


def _json(data: bytes, name: str) -> object:
    try:
        # Strict: an invalid byte must not load as U+FFFD (rails49/occupancy#191).
        # json refuses a leading byte-order mark, as FORMAT.md does.
        return json.loads(data.decode("utf-8"), parse_constant=_refuse_constant)
    except ValueError as err:
        raise R49Error("manifest/not-json", f"{name} is not UTF-8 JSON: {err}") from None


def _validate(model: type[_M], value: object, name: str) -> _M:
    try:
        return model.model_validate(value)
    except ValidationError as err:
        raise _refusal(err, name) from None


def _refuse_constant(name: str) -> object:
    # Python's json reads NaN, Infinity and -Infinity; JSON has none of them.
    raise ValueError(f"{name} is not JSON")


def _assert_version(manifest: dict[str, Any]) -> None:
    """Refuse a manifest that is not version 5 before anything else is read."""
    version = manifest.get("version")
    if type(version) in (int, float) and version == MANIFEST_VERSION:
        return
    raise R49Error(
        "manifest/version",
        f"Unsupported manifest version {json.dumps(version)}: this reader reads version "
        f"{MANIFEST_VERSION} only, and converts no older version.",
    )


def _refusal(err: ValidationError, name: str) -> R49Error:
    """The R49Error for a failed validation. When several rules are broken at
    once, an unknown key is reported first: it is the one most likely to explain
    the others."""
    issues = err.errors()
    unknown = [_dotted(issue) for issue in issues if issue["type"] == "extra_forbidden"]
    if unknown:
        names = ", ".join(f"`{key}`" for key in unknown)
        one = len(unknown) == 1
        return R49Error(
            "manifest/unknown-key",
            f"This archive uses {'a field' if one else 'fields'} this version of rails49-r49 "
            f"does not know ({names}). It may have been written for a newer version of the "
            f".r49 format, which a newer version of rails49-r49 can read. If {name} "
            f"was edited by hand, check the key {'name' if one else 'names'}.",
        )
    return R49Error(_rule(issues), str(err))


def _rule(issues: list[ErrorDetails]) -> FormatRule:
    def at(issue: ErrorDetails) -> object:
        return issue["loc"][-1] if issue["loc"] else None

    if any(i["type"] == "provenance" or at(i) in ("provenance", "proposed_by") for i in issues):
        return "manifest/provenance"
    if any(i["type"] == "duplicate_id" for i in issues):
        return "manifest/duplicate-id"
    if any(i["type"] == "filename" for i in issues):
        return "manifest/filename"
    if any(i["type"] == "exclusion_zone" for i in issues):
        return "manifest/exclusion-zone"
    if any(i["type"] == "block" for i in issues):
        return "manifest/block"
    return "manifest/schema"


def _dotted(issue: ErrorDetails) -> str:
    return ".".join(str(part) for part in issue["loc"])
