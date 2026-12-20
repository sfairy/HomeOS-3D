"""Shared Home Assistant entity capability vocabulary for generic devices."""

from __future__ import annotations

DOMAIN_CAPABILITIES = {
    'switch': ('toggle',),
    'input_boolean': ('toggle',),
    'light': ('toggle',),
    'select': ('select',),
    'input_select': ('select',),
    'number': ('number',),
    'input_number': ('number',),
    'button': ('press',),
    'input_button': ('press',),
    'climate': ('climate',),
    'fan': ('fan',),
    'cover': ('cover',),
    'media_player': ('media_player',),
    'sensor': (),
    'binary_sensor': (),
}


def entity_capabilities(entity_id, domain, attributes):
    resolved = domain or entity_id.partition('.')[0]
    attrs = attributes if isinstance(attributes, dict) else {}
    supported = attrs.get('supported_features')
    return {
        'entityId': entity_id,
        'domain': resolved,
        'capabilities': list(DOMAIN_CAPABILITIES.get(resolved, ())),
        'writable': bool(DOMAIN_CAPABILITIES.get(resolved, ())),
        'readable': True,
        'supportedFeatures': supported if isinstance(supported, int) and not isinstance(supported, bool) else 0,
    }


def device_entity_ids(entities, device_id):
    return sorted({
        entity.get('entityId') or entity.get('entity_id')
        for entity in entities or ()
        if (entity.get('deviceId') or entity.get('device_id')) == device_id
        and (entity.get('entityId') or entity.get('entity_id'))
    })
