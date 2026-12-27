import json
from typing import Optional

from sqlalchemy.orm import Session

from ..models import CustomPreset
from ..schemas import FilamentChannel, FilamentPreset


BUILTIN_PRESETS: list[FilamentPreset] = [
    FilamentPreset(
        id="bambu-pla-basic-cmyk",
        name="Bambu Lab PLA Basic CMYK + Jade White",
        brand="Bambu Lab",
        builtin=True,
        channels={
            "cyan": FilamentChannel(
                role="cyan",
                name="Bambu PLA Basic Cyan",
                vendor="Bambu Lab",
                material="PLA",
                color_hex="#0086D6",
                transmission_distance=3.5,
                density=1.24,
            ),
            "magenta": FilamentChannel(
                role="magenta",
                name="Bambu PLA Basic Magenta",
                vendor="Bambu Lab",
                material="PLA",
                color_hex="#EC008C",
                transmission_distance=3.0,
                density=1.24,
            ),
            "yellow": FilamentChannel(
                role="yellow",
                name="Bambu PLA Basic Yellow",
                vendor="Bambu Lab",
                material="PLA",
                color_hex="#F4EE2A",
                transmission_distance=6.0,
                density=1.24,
            ),
            "white": FilamentChannel(
                role="white",
                name="Bambu PLA Jade White",
                vendor="Bambu Lab",
                material="PLA",
                color_hex="#FFFFFF",
                transmission_distance=5.0,
                density=1.24,
            ),
            "black": FilamentChannel(
                role="black",
                name="Bambu PLA Basic Black",
                vendor="Bambu Lab",
                material="PLA",
                color_hex="#1A1A1A",
                transmission_distance=0.6,
                density=1.24,
            ),
        },
    ),
    FilamentPreset(
        id="sunlu-pla-cmyk",
        name="Sunlu PLA+ / Meta CMYK + Pure White",
        brand="Sunlu",
        builtin=True,
        channels={
            "cyan": FilamentChannel(
                role="cyan",
                name="Sunlu PLA+ Cyan",
                vendor="Sunlu",
                material="PLA+",
                color_hex="#0095D9",
                transmission_distance=3.8,
                density=1.24,
            ),
            "magenta": FilamentChannel(
                role="magenta",
                name="Sunlu PLA+ Magenta",
                vendor="Sunlu",
                material="PLA+",
                color_hex="#E4007F",
                transmission_distance=3.2,
                density=1.24,
            ),
            "yellow": FilamentChannel(
                role="yellow",
                name="Sunlu PLA+ Yellow",
                vendor="Sunlu",
                material="PLA+",
                color_hex="#F7D117",
                transmission_distance=5.8,
                density=1.24,
            ),
            "white": FilamentChannel(
                role="white",
                name="Sunlu PLA+ Pure White",
                vendor="Sunlu",
                material="PLA+",
                color_hex="#F8F8F8",
                transmission_distance=4.5,
                density=1.24,
            ),
            "black": FilamentChannel(
                role="black",
                name="Sunlu PLA+ Black",
                vendor="Sunlu",
                material="PLA+",
                color_hex="#1D1D1F",
                transmission_distance=0.6,
                density=1.24,
            ),
        },
    ),
    FilamentPreset(
        id="polymaker-polylite-cmyk",
        name="Polymaker PolyLite PLA CMYK",
        brand="Polymaker",
        builtin=True,
        channels={
            "cyan": FilamentChannel(
                role="cyan",
                name="PolyLite PLA Cyan",
                vendor="Polymaker",
                material="PLA",
                color_hex="#0077C8",
                transmission_distance=3.4,
                density=1.24,
            ),
            "magenta": FilamentChannel(
                role="magenta",
                name="PolyLite PLA Magenta",
                vendor="Polymaker",
                material="PLA",
                color_hex="#D62598",
                transmission_distance=2.9,
                density=1.24,
            ),
            "yellow": FilamentChannel(
                role="yellow",
                name="PolyLite PLA Yellow",
                vendor="Polymaker",
                material="PLA",
                color_hex="#FCE300",
                transmission_distance=5.5,
                density=1.24,
            ),
            "white": FilamentChannel(
                role="white",
                name="PolyLite PLA White",
                vendor="Polymaker",
                material="PLA",
                color_hex="#F4F4F4",
                transmission_distance=4.2,
                density=1.24,
            ),
            "black": FilamentChannel(
                role="black",
                name="PolyLite PLA Black",
                vendor="Polymaker",
                material="PLA",
                color_hex="#181818",
                transmission_distance=0.5,
                density=1.24,
            ),
        },
    ),
    FilamentPreset(
        id="esun-pla-plus-cmyk",
        name="eSUN PLA+ CMYK Bundle",
        brand="eSUN",
        builtin=True,
        channels={
            "cyan": FilamentChannel(
                role="cyan",
                name="eSUN PLA+ Light Blue",
                vendor="eSUN",
                material="PLA+",
                color_hex="#008FD5",
                transmission_distance=3.6,
                density=1.24,
            ),
            "magenta": FilamentChannel(
                role="magenta",
                name="eSUN PLA+ Magenta",
                vendor="eSUN",
                material="PLA+",
                color_hex="#D9017A",
                transmission_distance=3.1,
                density=1.24,
            ),
            "yellow": FilamentChannel(
                role="yellow",
                name="eSUN PLA+ Yellow",
                vendor="eSUN",
                material="PLA+",
                color_hex="#F2D600",
                transmission_distance=5.4,
                density=1.24,
            ),
            "white": FilamentChannel(
                role="white",
                name="eSUN PLA+ Cold White",
                vendor="eSUN",
                material="PLA+",
                color_hex="#F5F6F7",
                transmission_distance=4.6,
                density=1.24,
            ),
            "black": FilamentChannel(
                role="black",
                name="eSUN PLA+ Black",
                vendor="eSUN",
                material="PLA+",
                color_hex="#1B1B1B",
                transmission_distance=0.6,
                density=1.24,
            ),
        },
    ),
]


def _row_to_preset(row: CustomPreset) -> FilamentPreset:
    raw_channels = json.loads(row.filaments_json)
    channels = {k: FilamentChannel(**v) for k, v in raw_channels.items()}
    return FilamentPreset(
        id=f"custom-{row.id}",
        name=row.name,
        brand=row.brand,
        builtin=False,
        channels=channels,
    )


def list_all_presets(db: Session) -> list[FilamentPreset]:
    custom_rows = db.query(CustomPreset).order_by(CustomPreset.id.desc()).all()
    custom_presets = [_row_to_preset(r) for r in custom_rows]
    return [*BUILTIN_PRESETS, *custom_presets]


def get_preset_by_id(db: Session, preset_id: str) -> Optional[FilamentPreset]:
    for preset in BUILTIN_PRESETS:
        if preset.id == preset_id:
            return preset
    if preset_id.startswith("custom-"):
        try:
            row_id = int(preset_id.split("-", 1)[1])
        except ValueError:
            return None
        row = db.get(CustomPreset, row_id)
        if row:
            return _row_to_preset(row)
    return None


def create_custom_preset(db: Session, name: str, brand: str, channels: dict[str, FilamentChannel]) -> FilamentPreset:
    payload = {k: v.model_dump() for k, v in channels.items()}
    row = CustomPreset(name=name.strip(), brand=brand.strip() or "Custom", filaments_json=json.dumps(payload))
    db.add(row)
    db.commit()
    db.refresh(row)
    return _row_to_preset(row)


def is_builtin_preset(preset_id: str) -> bool:
    return any(p.id == preset_id for p in BUILTIN_PRESETS)


def delete_custom_preset(db: Session, preset_id: str) -> bool:
    if not preset_id.startswith("custom-"):
        return False
    try:
        row_id = int(preset_id.split("-", 1)[1])
    except ValueError:
        return False
    row = db.get(CustomPreset, row_id)
    if row is None:
        return False
    db.delete(row)
    db.commit()
    return True
