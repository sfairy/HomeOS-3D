from __future__ import annotations

from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session
from src.commerce.fulfill import _upsert_entitlements
from src.core.clock import utcnow
from src.core.models import Account, Base, Customer, Entitlement, License, Product


def _session() -> Session:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return Session(engine)


def test_upsert_entitlements_prefetches_once_and_updates_existing() -> None:
    session = _session()
    account = Account(
        email="buyer@example.com",
        password_hash="x",  # noqa: S106 - 测试夹具占位值
        is_active=True,
    )
    session.add(account)
    session.flush()
    customer = Customer(account_id=account.id, email=account.email, name="买家")
    session.add(customer)
    session.flush()
    product = Product(name="套餐", product_type="base", feature_codes_json='["a","b"]')
    session.add(product)
    session.flush()
    license_row = License(
        customer_id=customer.id,
        account_id=account.id,
        product_id=product.id,
        activation_code="A" * 16,
        active=True,
    )
    session.add(license_row)
    session.commit()

    selects: list[str] = []

    def before_cursor_execute(_conn, _cursor, statement, _params, _context, _executemany):
        if statement.lstrip().upper().startswith("SELECT") and "entitlements" in statement:
            selects.append(statement)

    event.listen(session.bind, "before_cursor_execute", before_cursor_execute)
    try:
        created = _upsert_entitlements(
            session,
            customer=customer,
            license=license_row,
            product=product,
            feature_codes=["a", "b", "c"],
            starts_at=utcnow(),
            expires_at=None,
        )
        session.commit()
        assert created == 3
        assert len(selects) == 1
        rows = session.scalars(select(Entitlement).where(Entitlement.license_id == license_row.id)).all()
        assert {row.feature_code for row in rows} == {"a", "b", "c"}
        selects.clear()

        updates = _upsert_entitlements(
            session,
            customer=customer,
            license=license_row,
            product=product,
            feature_codes=["a", "b", "c"],
            starts_at=utcnow(),
            expires_at=None,
        )
        session.commit()
        assert updates == 0
        assert len(selects) == 1
    finally:
        event.remove(session.bind, "before_cursor_execute", before_cursor_execute)
