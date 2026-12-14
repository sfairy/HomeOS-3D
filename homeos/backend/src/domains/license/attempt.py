"""Private, encrypted journal for one credential operation. Never serialize to an API."""

from __future__ import annotations

import hashlib
import json
import re
import secrets
from dataclasses import asdict, dataclass, replace

from .crypto import LicenseCryptoError, SecretCipher, parse_timestamp

_ATTEMPT_ID_PATTERN = re.compile(r'[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]')
_SHA256_PATTERN = re.compile(r'[0-9a-f]{64}')


@dataclass(frozen=True, repr=False)
class RecoveryAttempt:
    mode: str
    attempt_id: str
    phase: str
    instance_id: str
    license_id: str
    sequence: int
    encrypted_errors: bool
    source_tag: str
    original: str | None = None
    target_session: str | None = None
    target_hash: str | None = None
    deadline: str | None = None

    def digest(self) -> str:
        return hashlib.sha256(self.attempt_id.encode('ascii')).hexdigest()

    @classmethod
    def new(
        cls,
        snapshot: dict[str, object],
        enhanced: bool,
        encrypted_errors: bool,
    ) -> RecoveryAttempt:
        attempt_id = secrets.token_urlsafe(32)
        sequence = snapshot['sequence']
        if isinstance(sequence, bool) or not isinstance(sequence, int):
            raise LicenseCryptoError('本地授权恢复操作记录无效。')
        return cls(
            mode='enhanced' if enhanced else 'legacy',
            attempt_id=attempt_id,
            phase='intent',
            instance_id=str(snapshot['instance_id']),
            license_id=str(snapshot['license_id']),
            sequence=sequence,
            encrypted_errors=encrypted_errors,
            source_tag=cls.credential_tag(str(snapshot['recovery'])),
            target_hash=hashlib.sha256(attempt_id.encode('ascii')).hexdigest(),
        )

    @staticmethod
    def credential_tag(ciphertext: str) -> str:
        if not isinstance(ciphertext, str) or not ciphertext.isascii():
            raise LicenseCryptoError('本地恢复凭证密文无效。')
        return hashlib.sha256(ciphertext.encode('ascii')).hexdigest()

    def delivered(
        self,
        original: str,
        session: str,
        deadline: str,
    ) -> RecoveryAttempt:
        return replace(
            self,
            phase='ack_pending',
            original=original,
            target_session=session,
            target_hash=self.digest(),
            deadline=deadline,
        )

    def seal(self, cipher: SecretCipher) -> str:
        return cipher.encrypt(json.dumps(asdict(self), separators=(',', ':')))

    @classmethod
    def open(cls, cipher: SecretCipher, ciphertext: str) -> RecoveryAttempt:
        try:
            row = cls(**json.loads(cipher.decrypt(ciphertext)))
            if (
                row.mode not in ('legacy', 'enhanced')
                or row.phase not in ('intent', 'ack_pending')
                or not _ATTEMPT_ID_PATTERN.fullmatch(row.attempt_id)
                or type(row.sequence) is not int
                or row.sequence < 0
                or type(row.encrypted_errors) is not bool
                or not all(isinstance(x, str) and x for x in (row.instance_id, row.license_id))
                or not _SHA256_PATTERN.fullmatch(row.source_tag)
            ):
                raise ValueError
            if row.target_hash != row.digest():
                raise ValueError
            if row.phase == 'ack_pending':
                if (
                    row.mode != 'enhanced'
                    or not isinstance(row.target_session, str)
                    or not row.target_session
                    or not isinstance(row.original, str)
                    or not row.original
                    or not isinstance(row.deadline, str)
                    or not row.deadline
                    or row.source_tag != cls.credential_tag(row.original)
                ):
                    raise ValueError
                parse_timestamp(row.deadline)
            elif any(x is not None for x in (row.original, row.target_session, row.deadline)):
                raise ValueError
            return row
        except (LicenseCryptoError, ValueError, TypeError, AttributeError, RecursionError) as error:
            raise LicenseCryptoError('本地授权恢复操作记录无效。') from error


__all__ = ['RecoveryAttempt']
