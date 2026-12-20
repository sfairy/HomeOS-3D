from __future__ import annotations

from datetime import timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from src.core.clock import utcnow
from src.core.ids import code_hash
from src.core.models import Base, EmailVerification
from src.services.verification import _check_verification_code, _consume_verification_record


def _memory_session() -> Session:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return Session(engine)


def test_verification_code_is_consumed_atomically() -> None:
    session = _memory_session()
    record = EmailVerification(
        email="a@example.com",
        purpose="register",
        code_hash=code_hash("123456", "salt"),
        code_salt="salt",
        expires_at=utcnow() + timedelta(minutes=10),
        attempts=0,
    )
    session.add(record)
    session.commit()

    checked = _check_verification_code(session, email="a@example.com", purpose="register", code="123456")
    _consume_verification_record(session, checked, email="a@example.com")
    session.commit()

    with pytest.raises(HTTPException) as exc:
        _check_verification_code(session, email="a@example.com", purpose="register", code="123456")
    assert exc.value.status_code == 400


def test_concurrent_consume_only_one_wins() -> None:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as setup:
        record = EmailVerification(
            email="race@example.com",
            purpose="reset",
            code_hash=code_hash("654321", "salt"),
            code_salt="salt",
            expires_at=utcnow() + timedelta(minutes=10),
        )
        setup.add(record)
        setup.commit()
        record_id = record.id

    with Session(engine) as first, Session(engine) as second:
        row_a = first.get(EmailVerification, record_id)
        row_b = second.get(EmailVerification, record_id)
        assert row_a is not None and row_b is not None
        _consume_verification_record(first, row_a, email="race@example.com")
        first.commit()
        with pytest.raises(HTTPException) as exc:
            _consume_verification_record(second, row_b, email="race@example.com")
        assert exc.value.status_code == 409
        second.rollback()
