from __future__ import annotations

from fastapi import APIRouter

from . import listing, mutations, refund, settlement

router = APIRouter()

router.include_router(listing.router)
router.include_router(settlement.router)
router.include_router(refund.router)
router.include_router(mutations.router)

__all__ = ["router"]
