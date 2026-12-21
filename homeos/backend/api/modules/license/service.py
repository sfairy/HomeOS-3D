"""授权客户端：组合租约、生命周期、传输与状态能力门禁。"""

from __future__ import annotations

import asyncio
import threading
from datetime import datetime
from typing import Any

import httpx

from .crypto import LeaseVerifier, LicenseTransportCipher, SecretCipher
from .endpoints import LicenseEndpointPool
from .lease import (
    RETRY_DELAYS,
    EventLogLike,
    LicenseLeaseMixin,
    edition_from_products,
    lease_product_edition,
)
from .lifecycle import verify_license_trust_anchors
from .lifecycle_mixin import LicenseLifecycleMixin
from .process_lock import LicenseProcessLock
from .responses import LicenseClientError
from .status import LicenseStatusMixin
from .transport import LicenseTransportMixin
from ...config import Settings
from ...platform.database.database import Database

__all__ = [
    "RETRY_DELAYS",
    "LicenseClientError",
    "LicenseService",
    "edition_from_products",
    "lease_product_edition",
]


class LicenseService(LicenseLeaseMixin, LicenseLifecycleMixin, LicenseTransportMixin, LicenseStatusMixin):
    BINDING_CONFIRM_THROTTLE_SECONDS = 60.0

    def __init__(
        self,
        settings: Settings,
        database: Database,
        transport: httpx.AsyncBaseTransport | None,
        *,
        endpoint_pool: LicenseEndpointPool | None = None,
        event_log: EventLogLike | None = None,
        process_lock: LicenseProcessLock | None = None,
    ) -> None:
        self.settings = settings
        self.database = database
        self.event_log = event_log
        verify_license_trust_anchors(settings)
        self._event_lock = threading.RLock()
        self._observed_status = None
        self._event_failures = {}
        self.verifier = LeaseVerifier(trusted_keys=settings.license_trusted_public_keys)
        self.cipher = SecretCipher(settings.license_secret_key_path)
        self.transport_cipher = LicenseTransportCipher(
            settings.license_transport_public_key_path,
            settings.license_transport_key_id,
            settings.license_transport_public_key_sha256,
        )
        self._transport = transport
        self._endpoint_pool = endpoint_pool or LicenseEndpointPool(settings.effective_license_server_batches)
        self._task = None
        self._heartbeat_error_delay = float(RETRY_DELAYS[0])
        self._heartbeat_lock = asyncio.Lock()
        self._stop = asyncio.Event()
        self._schedule_changed = asyncio.Event()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._cached_instance_id = None
        self._startup_validation_pending = False
        self._owns_process_lock = process_lock is None
        self._process_lock = process_lock or LicenseProcessLock(settings.data_dir)
        self._retry_task = None
        self._failures = 0
        self._next_attempt = None
        self._manual_retry_after = 0.0
        self._activation_retry_after = 0.0
        self._error_code = None
        self._success_generation = 0
        self._legacy_rechecks_remaining = 0
        self._server_capabilities: tuple[bool, bool] | None = None
        self._probe_again_at = 0.0
        self._clock_sample: tuple[datetime, float] | None = None
        self._schedule_loop: asyncio.AbstractEventLoop | None = None
        self._last_binding_confirm_at = 0.0
        self._rate_limited_until = 0.0
        self._allow_cache: dict[tuple[str, int, str], tuple[float, bool]] = {}
        self._allow_cache_ttl_seconds = 2.0
        self._identity_snapshot: tuple[float, str, int] | None = None
        self._status_listeners: list[Any] = []
