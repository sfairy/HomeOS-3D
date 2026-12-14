"""面板文档实体引用与已保存窗帘配置读取（0.9.6 对齐）。

供 HA 服务调用侧判断梦幻帘轨道方向 / 普通轨道 / 点动开门器绑定使用，
不依赖任何 HTTP 层，可在后台线程里直接调用。
"""
from __future__ import annotations

from typing import Any


def is_virtual_entity_id(value: str) -> bool:
    return value.startswith("virtual.")


def _car_presence_entity(car: dict) -> str | None:
    raw_vehicle = car.get("vehicle")
    vehicle = raw_vehicle if isinstance(raw_vehicle, dict) else {}
    return vehicle.get("presenceEntityId") or car.get("presenceEntityId")


def _car_opening_entity_ids(car: dict) -> list[str]:
    result: list[str] = []
    doors = car.get("doors")
    for door in doors if isinstance(doors, list) else []:
        if isinstance(door, dict) and isinstance(door.get("entityId"), str):
            result.append(door["entityId"])
    opening = car.get("opening")
    if isinstance(opening, dict):
        for key in ("left", "right", "tailgate"):
            value = opening.get(key)
            if isinstance(value, dict) and isinstance(value.get("entityId"), str):
                result.append(value["entityId"])
    return result


def document_entity_references(value: Any) -> tuple[set[str], set[str]]:
    """Return general bindings and explicitly read-only vehicle bindings."""
    general: set[str] = set()
    read_only: set[str] = set()

    def walk(item: Any) -> None:
        if isinstance(item, dict):
            if item.get("type") == "interaction3d":
                properties = item.get("properties")
                devices = properties.get("devices") if isinstance(properties, dict) else None
                cars = devices.get("cars") if isinstance(devices, dict) else None
                for car in cars if isinstance(cars, list) else []:
                    if not isinstance(car, dict):
                        continue
                    presence_entity = _car_presence_entity(car)
                    if presence_entity:
                        read_only.add(presence_entity)
                    read_only.update(_car_opening_entity_ids(car))
                    tires = car.get("tirePressure")
                    if not isinstance(tires, dict) or tires.get("enabled") is not True:
                        continue
                    wheels = tires.get("wheels")
                    if not isinstance(wheels, dict):
                        continue
                    for wheel in ("fl", "fr", "rl", "rr", "front", "rear"):
                        wheel_entry = wheels.get(wheel)
                        if isinstance(wheel_entry, dict) and isinstance(wheel_entry.get("entityId"), str):
                            read_only.add(wheel_entry["entityId"])
            if item.get("type") == "weather":
                raw_bindings = item.get("bindings")
                bindings = raw_bindings if isinstance(raw_bindings, dict) else {}
                raw_sun = bindings.get("sun")
                sun_id = raw_sun.get("entityId") if isinstance(raw_sun, dict) else None
                general.add(str(sun_id or "sun.sun"))
            for key, child in item.items():
                normalized_key = str(key).casefold()
                if normalized_key in frozenset({"openingentityid", "presenceentityid"}):
                    continue
                if normalized_key.endswith("entityid") and isinstance(child, str) and "." in child:
                    if not is_virtual_entity_id(child):
                        general.add(child)
                    continue
                if normalized_key.endswith("entityids") and isinstance(child, list):
                    for child_entity in child:
                        if isinstance(child_entity, str) and "." in child_entity and not is_virtual_entity_id(child_entity):
                            general.add(child_entity)
                    continue
                walk(child)
        elif isinstance(item, list):
            for child in item:
                walk(child)

    walk(value)
    return general, read_only


def saved_cover_properties(document: dict, entity_id: str, control_id: str, popup_id: str | None) -> dict | None:
    """Only an unambiguous saved 2D binding can identify a rail request."""
    controls: list[Any] = []
    if popup_id:
        for popup in document.get("customPopups", []) if isinstance(document.get("customPopups"), list) else []:
            if not isinstance(popup, dict) or popup.get("id") != popup_id:
                continue
            modules = popup.get("modules", [])
            for module in modules if isinstance(modules, list) else []:
                if isinstance(module, dict) and module.get("type") == "cover" and module.get("entityId") == entity_id:
                    controls.append(module)
    else:
        groups = [document, *(document.get("pages", []) if isinstance(document.get("pages"), list) else [])]
        for group in groups:
            if not isinstance(group, dict):
                continue
            items = group.get("sharedComponents" if group is document else "components", [])
            for item in items if isinstance(items, list) else []:
                if not isinstance(item, dict):
                    continue
                bindings = item.get("bindings")
                entity = bindings.get("entity") if isinstance(bindings, dict) else None
                if not isinstance(entity, dict) or entity.get("entityId") != entity_id:
                    continue
                controls.append(item)
    matches = [item.get("properties") for item in controls if isinstance(item, dict) and item.get("id") == control_id]
    if len(matches) == 1 and isinstance(matches[0], dict):
        return matches[0]
    return None


def dream_cover_directions(value: Any, entity_id: str) -> set[bool]:
    """Ordinary components, popup modules and saved 3D curtain bindings."""
    directions: set[bool] = set()
    if isinstance(value, dict):
        properties = value.get("properties")
        properties = properties if isinstance(properties, dict) else {}
        if properties.get("coverKind", value.get("coverKind")) == "dream":
            bindings = value.get("bindings")
            entity = bindings.get("entity") if isinstance(bindings, dict) else None
            if value.get("entityId") == entity_id or (
                isinstance(entity, dict) and entity.get("entityId") == entity_id
            ):
                return {properties.get("coverMotorDirection") == "reversed"}
        for child in value.values():
            directions |= dream_cover_directions(child, entity_id)
        return directions
    if isinstance(value, list):
        for child in value:
            directions |= dream_cover_directions(child, entity_id)
    return directions


def document_uses_momentary_door_switch(value: Any, entity_id: str) -> bool:
    """Look only at authored 3D door-opener bindings, including nested controls."""
    if isinstance(value, dict):
        if value.get("type") == "interaction3d":
            properties = value.get("properties")
            environment = properties.get("environment") if isinstance(properties, dict) else None
            doors = environment.get("doorOpeners") if isinstance(environment, dict) else None
            return isinstance(doors, list) and any(
                isinstance(door, dict) and door.get("entityId") == entity_id for door in doors
            )
        return any(document_uses_momentary_door_switch(child, entity_id) for child in value.values())
    if isinstance(value, list):
        return any(document_uses_momentary_door_switch(child, entity_id) for child in value)
    return False


def document_entity_ids(value: Any) -> set[str]:
    """Return the complete state subscription set for a panel document."""
    general, read_only = document_entity_references(value)
    return general | read_only


__all__ = [
    "document_entity_ids",
    "document_entity_references",
    "document_uses_momentary_door_switch",
    "dream_cover_directions",
    "is_virtual_entity_id",
    "saved_cover_properties",
]
