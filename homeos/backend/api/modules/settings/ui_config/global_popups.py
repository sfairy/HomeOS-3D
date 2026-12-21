from __future__ import annotations

import hmac
import json
import secrets
from copy import deepcopy

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from .models import GlobalCustomPopupState

#: 撤销回执签名密钥（进程内随机；回执只对当前进程生命周期内的撤销有效）。
_UNDO_KEY = secrets.token_bytes(32)


def _canonical(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def global_popup_state(database: Session) -> GlobalCustomPopupState:
    state = database.get(GlobalCustomPopupState, 1)
    if state is None:
        state = GlobalCustomPopupState(id = 1, revision = 1, popups_json = '[]')
        database.add(state)
        database.flush()
    return state

def global_popups(database: Session, *, require_readable: bool = False) -> list[dict]:
    """读取全局组合弹窗列表。

    ``require_readable=True`` 时把「存储内容不是合法 JSON 数组」当成错误抛出 409：
    删除 / 覆盖图片前必须证明弹窗里没有引用它，读不出来时按「可能引用」处理，
    否则一次坏配置就能把仍在使用中的图片删掉（修复点）。
    """
    state = global_popup_state(database)
    try:
        value = json.loads(state.popups_json)
        if not isinstance(value, list):
            raise ValueError('global popups must be an array')
    except (TypeError, ValueError) as error:
        if require_readable:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail='无法核对全局组合弹窗的图片引用，请先恢复弹窗配置后再删除或覆盖。',
            ) from error
        value = []
    return value

def popup_reference_ids(value) -> set[str]:
    result = set()
    if isinstance(value, dict):
        if value.get('popupSource') == 'custom' and isinstance(value.get('popupId'), str):
            result.add(value['popupId'])
        for item in value.values():
            result.update(popup_reference_ids(item))
    elif isinstance(value, list):
        for item in value:
            result.update(popup_reference_ids(item))
    return result

def remap_popup_references(value, replacements: dict[str, str]) -> None:
    if isinstance(value, dict):
        if value.get('popupSource') == 'custom' and value.get('popupId') in replacements:
            value['popupId'] = replacements[value['popupId']]
        for item in value.values():
            remap_popup_references(item, replacements)
    elif isinstance(value, list):
        for item in value:
            remap_popup_references(item, replacements)

def clear_popup_references(value, popup_ids: set[str], changes: list | None = None, path: tuple = ()) -> int:
    '''把指向已删除全局弹窗的操作转换为显式的空操作。

    ``changes`` 非空时记录被清空的位置与原动作，供撤销回执在「同一修订未变」时恢复。
    '''
    if not popup_ids:
        return 0
    if isinstance(value, dict):
        data = value.get('data')
        if value.get('type') == 'more-info' and isinstance(data, dict) and data.get('popupSource') == 'custom' and data.get('popupId') in popup_ids:
            if changes is not None:
                changes.append([list(path), deepcopy(value)])
            value.clear()
            value.update({
                'type': 'none',
                'data': { } })
            return 1
        return sum(
            clear_popup_references(item, popup_ids, changes, (*path, key))
            for key, item in value.items()
        )
    if isinstance(value, list):
        return sum(
            clear_popup_references(item, popup_ids, changes, (*path, index))
            for index, item in enumerate(value)
        )
    return 0


def popup_undo_receipt(owner: str, project_id: str, revision: int, changes: list) -> dict:
    """签发一次弹窗引用清空的撤销回执（绑定 owner / 项目 / 修订 / 变更集）。"""
    data = _canonical([owner, project_id, revision, changes])
    return {
        'projectId': project_id,
        'revision': revision,
        'changes': changes,
        'signature': hmac.digest(_UNDO_KEY, data.encode('utf-8'), 'sha256').hex(),
    }


def restore_popup_references(owner: str, draft, receipt, added_ids) -> dict | None:
    """只在草稿仍是当初那个未变修订、且对应弹窗已被重新加回时，回放清空的引用槽位。"""
    if draft is None or not isinstance(receipt, dict) or not added_ids:
        return None
    if draft.revision != receipt.get('revision'):
        return None
    changes = receipt.get('changes')
    signature = receipt.get('signature')
    if not changes or not isinstance(changes, list) or not isinstance(signature, str) or not signature.isascii():
        return None
    expected = popup_undo_receipt(owner, draft.project_id, draft.revision, changes)
    if not hmac.compare_digest(signature, expected['signature']):
        return None
    try:
        document = json.loads(draft.document_json)
    except (TypeError, ValueError):
        return None
    if not isinstance(document, dict):
        return None
    for entry in changes:
        if not isinstance(entry, list) or len(entry) != 2:
            return None
        path, action = entry
        if not isinstance(path, list) or not path or not isinstance(action, dict):
            return None
        data = action.get('data')
        popup_id = data.get('popupId') if isinstance(data, dict) else None
        if not isinstance(popup_id, str) or popup_id not in added_ids:
            return None
        slot = document
        try:
            for key in path:
                slot = slot[key]
        except (KeyError, IndexError, TypeError):
            return None
        if not isinstance(slot, dict) or slot != {'type': 'none', 'data': {}}:
            return None
        slot.update(deepcopy(action))
    return document

def hydrate_document_popups(database: Session, document: dict, *, referenced_only: bool = False) -> dict:
    hydrated = deepcopy(document)
    popups = global_popups(database)
    if referenced_only:
        referenced = popup_reference_ids(hydrated)
        popups = [popup for popup in popups if popup.get('id') in referenced]
    hydrated['customPopups'] = deepcopy(popups)
    return hydrated

def strip_document_popups(document: dict) -> dict:
    stored = deepcopy(document)
    stored['customPopups'] = []
    return stored
