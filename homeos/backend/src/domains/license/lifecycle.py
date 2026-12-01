from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import platform
import re
import secrets
import subprocess
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from .crypto import LicenseCryptoError, parse_timestamp
from ...config import Settings

logger = logging.getLogger("homeos.license.lifecycle")


# ===== allow_cache.py =====
def cached_allow(
    allow_cache: dict[tuple[str, int, str], tuple[float, bool]],
    identity_snapshot: tuple[float, str, int] | None,
    feature: str | None,
    now: float,
) -> bool | None:
    """命中返回判定；未命中/过期返回 None（调用方再走 ``allows``）。"""
    if identity_snapshot is None or identity_snapshot[0] <= now:
        return None
    cached = allow_cache.get((identity_snapshot[1], identity_snapshot[2], feature or "*"))
    if cached is None or cached[0] <= now:
        return None
    return cached[1]


# ===== grace.py =====
def grace_days(settings: Any) -> int:
    """宽限窗口天数：开关关闭或取值非法时为 0（= 不宽限）。"""
    if not getattr(settings, "license_expired_grace", False):
        return 0
    try:
        value = int(getattr(settings, "license_expired_grace_days", 0) or 0)
    except (TypeError, ValueError):  # fmt: skip
        logger.warning("LICENSE_EXPIRED_GRACE_DAYS 不是整数，按不宽限处理")
        return 0
    return max(0, value)


#: 允许进入宽限窗口的授权状态。
#:
#: ``ACTIVE`` / ``GRACE``：正常与已进入宽限；``STARTUP_VALIDATION_REQUIRED``：进程刚起、
#: 还没联网确认（此时不该因为「没网」就停掉全屋控制）。
GRACE_ALLOWED_STATUSES = frozenset({"ACTIVE", "GRACE", "STARTUP_VALIDATION_REQUIRED", ""})


def evaluate(service: Any) -> bool:
    """租约是否处于「已过期但仍在宽限窗口内」（或尚未过期）。

    ``service`` 需要提供 ``settings`` / ``database`` / ``verifier`` / ``_state`` /
    ``_record_failure`` 五项（即 ``LicenseService`` 的本体）。用鸭子类型而不是 import
    具体类，避免 service ↔ grace 循环依赖。
    """
    settings = service.settings
    if not settings.license_required:
        return True
    days = grace_days(settings)
    if days <= 0:
        return False
    try:
        with service.database.session_factory() as session:
            state = service._state(session)
    except Exception:
        logger.warning("宽限期判定读取授权状态失败，按不可用处理", exc_info=True)
        return False
    # 状态门：宽限只对「授权仍然有效、只是过期」成立。``REVOKED``（停用 / 退款回收）、
    # ``INSTANCE_CHANGED``（已解绑换机）这类终态必须立刻失效 —— 否则后台停用之后，
    # 客户机在「租约剩余 + 90 天宽限」内仍能开关设备，等于退款没回收授权。
    status = str(getattr(state, "status", "") or "").upper()
    if status not in GRACE_ALLOWED_STATUSES:
        logger.info("宽限期判定：授权状态为 %s，不进入宽限", status or "(空)")
        return False
    if not (state.signed_lease and state.license_id and state.lease_id and state.session_id):
        return False
    try:
        body = service.verifier.verify(state.signed_lease, state.instance_id)
        issued_at = parse_timestamp(body["issuedAt"])
        expires_at = parse_timestamp(body["expiresAt"])
    except LicenseCryptoError as error:
        logger.warning("宽限期判定：本地租约验签失败（%s）", error)
        service._record_failure("本地校验", error, sensitive_values=(state.signed_lease,))
        return False
    now = datetime.now(UTC)
    if issued_at > now + timedelta(seconds=settings.license_clock_skew_seconds):
        return False
    if body["activationCodeId"] != state.license_id or body["leaseSequence"] != state.lease_sequence:
        return False
    if expires_at > now:
        # 没过期：正常路径（``allows``）会按能力码放行，这里不必重复授权。
        return True
    return (now - expires_at) <= timedelta(days=days)


# ===== hardware.py =====
INVALID_IDENTIFIERS = {
    "",
    "none",
    "unknown",
    "not specified",
    "default string",
    "system serial number",
    "to be filled by o.e.m.",
}


@dataclass(frozen=True)
class HardwareIdentity:
    """安装实例身份三元组，一经创建就不应再被改动。

    ``instance_id`` 用于授权服务侧的绑定与租约校验；``machine_id`` / ``board_id`` 是
    两类标识各自的哈希，仅用于诊断「到底是机器变了还是主板变了」。
    """

    instance_id: str
    machine_id: str
    board_id: str


def _clean(value: str) -> str:
    normalized = " ".join(value.strip().split()).lower()
    return "" if normalized in INVALID_IDENTIFIERS else normalized


def _read(path: str) -> str:
    try:
        return _clean(Path(path).read_text(encoding="utf-8", errors="ignore"))
    except OSError:
        return ""


def _command(*command: str) -> str:
    try:
        result = subprocess.run(command, check=True, capture_output=True, text=True, timeout=3)
    except (OSError, subprocess.SubprocessError):  # fmt: skip
        return ""
    return result.stdout


def _machine_identity(override: str = "") -> str:
    if _clean(override):
        return _clean(override)
    for path in ("/host/etc/machine-id", "/etc/machine-id", "/var/lib/dbus/machine-id"):
        value = _read(path)
        if not value:
            continue
        return value
    if platform.system() == "Darwin":
        ioreg = _command("/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice")
        match = re.search('"IOPlatformUUID"\\s*=\\s*"([^"\\n]+)', ioreg)
        if match:
            return _clean(match.group(1))
    return ""


def _board_identity(override: str = "") -> str:
    if _clean(override):
        return _clean(override)
    values = [
        _read("/host/sys/class/dmi/id/board_serial"),
        _read("/host/sys/class/dmi/id/product_uuid"),
        _read("/host/sys/class/dmi/id/board_name"),
        _read("/host/sys/class/dmi/id/board_vendor"),
        _read("/sys/class/dmi/id/board_serial"),
        _read("/sys/class/dmi/id/product_uuid"),
        _read("/sys/class/dmi/id/board_name"),
        _read("/sys/class/dmi/id/board_vendor"),
    ]
    if platform.system() == "Darwin":
        ioreg = _command("/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice")
        for key in ("board-id", "mlb-serial-number", "IOPlatformSerialNumber", "serial-number"):
            match = re.search(f'"{re.escape(key)}"\\s*=\\s*(?:<)?"?([^"\\n>]+)', ioreg)
            if not match:
                continue
            values.append(_clean(match.group(1)))
    return "|".join(sorted({value for value in values if value}))


_VIRTUAL_NET_PREFIXES = (
    "lo",
    "docker",
    "br-",
    "veth",
    "virbr",
    "tun",
    "tap",
    "fw",
    "awdl",
    "llw",
    "utun",
    "bridge",
)


def _network_identity() -> str:
    macs: set[str] = set()
    sys_net = Path("/sys/class/net")
    if sys_net.is_dir():
        for entry in sys_net.iterdir():
            name = entry.name.lower()
            if name == "lo" or any(name.startswith(prefix) for prefix in _VIRTUAL_NET_PREFIXES):
                continue
            if not (entry / "device").exists():
                continue
            mac = _read(str(entry / "address"))
            if mac and mac != "00:00:00:00:00:00":
                macs.add(mac)
    if platform.system() == "Darwin":
        ifconfig = _command("/sbin/ifconfig", "-a")
        current_name = ""
        for line in ifconfig.splitlines():
            header = re.match(r"^([a-zA-Z0-9]+):", line)
            if header:
                current_name = header.group(1).lower()
                continue
            if (
                not current_name
                or current_name == "lo0"
                or any(current_name.startswith(prefix) for prefix in _VIRTUAL_NET_PREFIXES)
            ):
                continue
            match = re.search(r"ether\s+([0-9a-f:]+)", line, re.IGNORECASE)
            if match:
                mac = _clean(match.group(1))
                if mac and mac != "00:00:00:00:00:00":
                    macs.add(mac)
    return "|".join(sorted(macs))


def _host_binding_seal(machine: str, board: str) -> str:
    parts = [
        f"machine={machine}",
        f"board={board}",
        f"net={_network_identity()}",
        f"node={_clean(platform.node())}",
        f"system={_clean(platform.system())}",
        f"machine_type={_clean(platform.machine())}",
    ]
    return hashlib.sha256("\x00".join(parts).encode("utf-8")).hexdigest()


def _write_private_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(f".{path.name}.{secrets.token_hex(8)}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            output.write(content)
        os.replace(temporary, path)
        os.chmod(path, 0o600)
    finally:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass


def _persistent_fallback_identity(path: Path, host_seal: str) -> str:
    if not host_seal:
        raise RuntimeError("无法计算本机宿主封印，拒绝使用可拷贝的兜底设备标识。")

    secret = ""
    stored_seal = ""
    try:
        raw = path.read_text(encoding="utf-8").strip()
    except OSError:
        raw = ""
    if raw:
        os.chmod(path, 0o600)
        if raw.startswith("{"):
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                payload = {}
            if isinstance(payload, dict):
                secret = _clean(str(payload.get("secret") or ""))
                stored_seal = _clean(str(payload.get("host_seal") or ""))

    if (
        secret
        and stored_seal
        and len(secret) >= 32
        and len(stored_seal) == len(host_seal)
        and secrets.compare_digest(stored_seal, host_seal)
    ):
        return secret

    secret = secrets.token_hex(32)
    _write_private_text(
        path,
        json.dumps({"secret": secret, "host_seal": host_seal}, separators=(",", ":")) + "\n",
    )
    return secret


def hardware_identity(
    *, machine_override: str = "", board_override: str = "", required: bool = True, fallback_path: Path | None = None
) -> HardwareIdentity:
    """按机器与主板标识计算硬件身份。

    ``required`` 为 True 时拿不到完整标识必须报错或走兜底，False 允许退化为开发值；
    ``fallback_path`` 为 None 表示不允许兜底。

    异常: RuntimeError —— required 为真但标识缺失，且无法创建兜底 ID。
    """
    machine = _machine_identity(machine_override)
    board = _board_identity(board_override)
    used_fallback = False
    host_extra = ""
    if required and (not machine or not board) and fallback_path is not None:
        host_seal = _host_binding_seal(machine, board)
        try:
            fallback = _persistent_fallback_identity(fallback_path, host_seal)
        except OSError as error:
            raise RuntimeError("无法读取完整硬件 ID，也无法创建持久化兜底设备标识。") from error
        if not machine:
            machine = f"fallback-machine:{fallback}"
        if not board:
            board = f"fallback-board:{fallback}"
        used_fallback = True
        host_extra = host_seal
    if required and (not machine or not board):
        missing = "主板" if machine else "机器"
        raise RuntimeError(f"无法读取{missing} ID，不能建立硬件绑定授权。")
    if not machine:
        machine = f"development-machine:{platform.node()}"
    if not board:
        board = f"development-board:{platform.node()}"
    if used_fallback:
        material = (f"homeos-hardware-v2\x00machine={machine}\x00board={board}\x00host={host_extra}").encode()
    else:
        material = f"homeos-hardware-v1\x00machine={machine}\x00board={board}".encode()
    return HardwareIdentity(
        instance_id=hashlib.sha256(material).hexdigest(),
        machine_id=hashlib.sha256(f"homeos-machine-v1\x00{machine}".encode()).hexdigest(),
        board_id=hashlib.sha256(f"homeos-board-v1\x00{board}".encode()).hexdigest(),
    )


def hardware_instance_id(
    *, machine_override: str = "", board_override: str = "", required: bool = True, fallback_path: Path | None = None
) -> str:
    """只需实例 ID 时的便捷封装，参数语义与 ``hardware_identity`` 完全一致。"""
    return hardware_identity(
        machine_override=machine_override, board_override=board_override, required=required, fallback_path=fallback_path
    ).instance_id


# ===== heartbeat.py =====
#: 心跳间隔下限（秒）：商店下发的 heartbeatIn 再小也不能低于这个值，否则会把商店打爆。
#: 允许用 HOMEOS_LICENSE_HEARTBEAT_SECONDS 覆盖（现场排障时想更频繁地拉状态）。
DEFAULT_MIN_HEARTBEAT_SECONDS = 30


def min_heartbeat_seconds() -> int:
    """心跳间隔下限（秒）：环境变量优先，缺失或非法值回落到 30，且至少 1 秒。"""
    raw = os.getenv("HOMEOS_LICENSE_HEARTBEAT_SECONDS")
    if not raw:
        return DEFAULT_MIN_HEARTBEAT_SECONDS
    try:
        value = int(raw)
    except (TypeError, ValueError):  # fmt: skip
        # 写错的值不阻断启动：回落到默认下限即可，但要留痕（现场排障时常在这一行）。
        logger.warning(
            "HOMEOS_LICENSE_HEARTBEAT_SECONDS 不是整数，按 %s 秒处理: %r", DEFAULT_MIN_HEARTBEAT_SECONDS, raw
        )
        return DEFAULT_MIN_HEARTBEAT_SECONDS
    return max(1, value)


def heartbeat_seconds(raw: Any, default: int = 300) -> int:
    """商店返回的心跳间隔（秒）。

    ``heartbeatIn`` 是远端 JSON 字段：``None`` / ``"5m"`` / 列表都会让裸 ``int()`` 抛
    ``TypeError``/``ValueError``，而这条路径上调用方只捕获 ``LicenseClientError`` ——
    一次畸形响应就会把「已写入的激活状态」留在库里、却给用户一个 500。
    """
    if isinstance(raw, bool) or not isinstance(raw, (int, float, str)):
        return default
    try:
        value = int(float(raw))
    except (TypeError, ValueError):  # fmt: skip
        logger.warning("商店返回的 heartbeatIn 非法，按默认 %s 秒处理: %r", default, raw)
        return default
    return value if value > 0 else default


# ===== status_view.py =====
#: 不可被 INVALID 覆盖的终端态：吊销 / 停用 / 到期这类结论要原样展示给用户。
TERMINAL_STATES = frozenset(
    {
        "INVALID",
        "REVOKED",
        "DEACTIVATED",
        "CLOCK_ROLLBACK",
        "REMOTE_REJECTED",
        "INSTANCE_CHANGED",
        "INSTANCE_MISMATCH",
        "RECOVERY_REQUIRED",
    }
)

#: 这些状态下「本地校验失败」才是关键结论（其余终端态本身就是结论）。
_UNVERIFIED_OVERRIDABLE = frozenset({"ACTIVE", "CONNECTION_WARNING", "STARTUP_VALIDATION_REQUIRED"})


def aware(value: datetime | None) -> datetime | None:
    """把 naive datetime 视作 UTC（库里存的一律是 UTC，读出来会丢 tzinfo）。"""
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=UTC)


def signed_timestamp(payload: dict, key: str) -> datetime | None:
    """读签名租约里的时间戳；缺失或格式异常时返回 ``None``（由调用方决定降级口径）。"""
    raw = payload.get(key)
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return aware(parse_timestamp(raw))
    except (LicenseCryptoError, TypeError, ValueError):  # fmt: skip
        # 租约时间戳坏了等于「没有可信时间锚点」：上层据此跳过时钟回拨判定，
        # 不能让它把整个状态接口打挂 —— 但要留痕，否则时钟问题永远查不出来。
        logger.warning("签名租约的 %s 时间戳无法解析，按缺失处理: %r", key, raw, exc_info=True)
        return None


def mask_email(email: str | None) -> str | None:
    """邮箱脱敏：``ab***@example.com``。状态面板要展示又不宜全明文。"""
    value = (email or "").strip()
    if not value or "@" not in value:
        return value or None
    local, _, domain = value.partition("@")
    masked_local = local[:1] + "***" if len(local) <= 2 else local[:2] + "***"
    return f"{masked_local}@{domain}"


def decide_effective_status(
    *,
    base_status: str,
    base_error: str | None,
    signed_lease: dict,
    now: datetime | None,
    skew_seconds: int,
    lease_expires: datetime | None,
    license_required: bool,
    startup_pending: bool,
) -> tuple[str, str | None]:
    """按「时钟 → 到期 → 启动待验证」的顺序推算面板状态（不改库、不打日志）。"""
    status = base_status
    error = base_error

    server_issued_at = signed_timestamp(signed_lease, "issuedAt")
    if now is not None and server_issued_at is not None:
        from datetime import timedelta

        if server_issued_at > now + timedelta(seconds=skew_seconds):
            return (
                "CLOCK_ROLLBACK",
                "授权服务器签发的租约时间晚于本机时间，请校准系统时间后重试。",
            )

    if (
        now is not None
        and lease_expires is not None
        and lease_expires <= now
        and status in {"ACTIVE", "CONNECTION_WARNING"}
    ):
        status = "LEASE_EXPIRED"
        if not error:
            error = "授权租约已到期。"

    if license_required and startup_pending and status in {"ACTIVE", "CONNECTION_WARNING"}:
        status = "STARTUP_VALIDATION_REQUIRED"
        error = error or "服务重启后正在等待授权后台确认最新租约。"

    return status, error


def downgrade_if_unverified(status: str, error: str | None, *, verified: bool) -> tuple[str, str | None]:
    """本地签名 / 会话校验失败时降到 INVALID；终端态原样保留。"""
    if verified or status not in _UNVERIFIED_OVERRIDABLE:
        return status, error
    return "INVALID", "本地授权签名或会话记录校验失败，请联系管理员检查。"


def lease_features_and_products(
    *,
    signed_lease: dict,
    cached_feature_set: str | None,
    allowed: bool,
) -> tuple[list, list[dict]]:
    """从签名租约（或本地缓存）取出 features 列表与可见商品。

    能力清单以**签名租约**为准（服务端签的 features/entitlements 不可被改），
    ``feature_set`` 只是本地缓存，租约不可读时才退回它。
    """
    lease_features = signed_lease.get("features")
    if not isinstance(lease_features, list):
        try:
            lease_features = json.loads(cached_feature_set or "[]")
        except json.JSONDecodeError:
            # 本地缓存坏了就当真没有能力：租约可读时上面已经用它了，这条只是最后兜底。
            logger.warning("本地 feature_set 缓存不是合法 JSON，按空能力处理", exc_info=True)
            lease_features = []

    visible_products: list[dict] = []
    raw_products = signed_lease.get("products")
    if isinstance(raw_products, list):
        for product_entry in raw_products:
            if not isinstance(product_entry, dict) or not isinstance(product_entry.get("name"), str):
                continue
            product_name = product_entry["name"].strip()
            if not product_name:
                continue
            product_type = product_entry.get("type") if isinstance(product_entry.get("type"), str) else "module"
            expires_at = product_entry.get("expiresAt") if isinstance(product_entry.get("expiresAt"), str) else None
            visible_products.append({"name": product_name, "type": product_type, "expiresAt": expires_at})
    if allowed and not visible_products:
        visible_products = [{"name": "基础版", "type": "base", "expiresAt": None}]
    return lease_features, visible_products


# ===== trust.py =====
KEY_PREPARATION_HINT = (
    "请确认 keys/ 下的 license-public.pem 与 license-transport-public.pem 是**授权商店"
    "当前那一代**公钥的镜像（把 homeos-store/keys/local 下的同名公钥同步过来即可），"
    "两个文件的 sha256 必须与 backend/src/config.py 里的 DEFAULT_LICENSE_PUBLIC_KEY_SHA256 / "
    "DEFAULT_LICENSE_TRANSPORT_PUBLIC_KEY_SHA256 一致；也可用启动器按公钥文件字节注入 "
    "APP_LICENSE_PUBLIC_KEY_SHA256 / APP_LICENSE_TRANSPORT_PUBLIC_KEY_SHA256 覆盖。"
)


def _file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_license_trust_anchors(settings: Settings) -> None:
    for key_id, (path, expected) in settings.license_trusted_public_keys.items():
        if not path.exists():
            raise RuntimeError(f"""授权签名公钥缺失：{path}。{KEY_PREPARATION_HINT}""")
        if expected:
            actual = _file_sha256(path)
            if not hmac.compare_digest(actual, expected):
                raise RuntimeError(
                    f"""授权签名公钥指纹不匹配（keyId={key_id}）："""
                    f"""期望 {expected}，实际 {actual}。{KEY_PREPARATION_HINT}"""
                )
    transport_path = settings.license_transport_public_key_path
    if not transport_path.exists():
        raise RuntimeError(f"""授权传输公钥缺失：{transport_path}。{KEY_PREPARATION_HINT}""")
    actual = _file_sha256(transport_path)
    expected = settings.license_transport_public_key_sha256
    if not hmac.compare_digest(actual, expected):
        raise RuntimeError(f"""授权传输公钥指纹不匹配：期望 {expected}，实际 {actual}。{KEY_PREPARATION_HINT}""")
