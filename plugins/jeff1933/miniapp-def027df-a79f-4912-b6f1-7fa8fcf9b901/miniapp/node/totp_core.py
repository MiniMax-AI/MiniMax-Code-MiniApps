"""RFC 6238 TOTP implementation and otpauth:// parsing. Standard library only."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import struct
import time
from urllib.parse import parse_qs, unquote, urlsplit

BASE32_ALPHABET = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
ALGORITHMS = {
    "SHA1": hashlib.sha1,
    "SHA256": hashlib.sha256,
    "SHA512": hashlib.sha512,
}
DEFAULT_DIGITS = 6
DEFAULT_PERIOD = 30
DEFAULT_ALGORITHM = "SHA1"
MIN_SECRET_CHARS = 16
MAX_SECRET_CHARS = 256
MAX_INPUT_CHARS = 4096


class TotpError(ValueError):
    """A validation or computation error with a user-presentable message."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def normalize_secret(raw: str) -> str:
    """Normalize a Base32 secret (strip spaces, dashes and padding; uppercase)."""
    if not isinstance(raw, str):
        raise TotpError("SECRET_EMPTY", "请先输入 2FA 密钥。")
    cleaned = re.sub(r"[\s\-]+", "", raw).upper().rstrip("=")
    if not cleaned:
        raise TotpError("SECRET_EMPTY", "请先输入 2FA 密钥。")
    bad = sorted({ch for ch in cleaned if ch not in BASE32_ALPHABET})
    if bad:
        shown = " ".join(bad[:6])
        raise TotpError(
            "SECRET_INVALID_CHARS",
            f"密钥包含无效字符（{shown}）。Base32 密钥只能包含字母 A–Z 和数字 2–7。",
        )
    if len(cleaned) < MIN_SECRET_CHARS:
        raise TotpError(
            "SECRET_TOO_SHORT",
            "密钥太短。常见的 2FA 密钥至少 16 位，请检查是否复制完整。",
        )
    if len(cleaned) > MAX_SECRET_CHARS:
        raise TotpError("SECRET_TOO_LONG", "密钥过长，请检查是否粘贴了多余内容。")
    return cleaned


def decode_secret(secret: str) -> bytes:
    padded = secret + "=" * ((8 - len(secret) % 8) % 8)
    try:
        return base64.b32decode(padded, casefold=False)
    except Exception as exc:  # noqa: BLE001 - surface a stable error to the caller
        raise TotpError("SECRET_INVALID", "无法解析密钥，请检查是否复制完整。") from exc


def mask_secret(secret: str) -> str:
    if len(secret) <= 8:
        return "*" * len(secret)
    return secret[:4] + "*" * (len(secret) - 8) + secret[-4:]


def _parse_int(value: str, name: str, low: int, high: int, default: int) -> int:
    if value is None or value == "":
        return default
    try:
        number = int(value)
    except (TypeError, ValueError) as exc:
        raise TotpError("URI_INVALID", f"链接中的 {name} 参数不是有效数字。") from exc
    if number < low or number > high:
        raise TotpError("URI_INVALID", f"链接中的 {name} 参数超出支持范围（{low}–{high}）。")
    return number


def parse_uri(uri: str) -> dict:
    parts = urlsplit(uri)
    if parts.scheme.lower() != "otpauth" or parts.netloc.lower() != "totp":
        raise TotpError("URI_UNSUPPORTED", "只支持 otpauth://totp/ 类型的两步验证链接。")
    query = parse_qs(parts.query, keep_blank_values=True)
    secret_raw = (query.get("secret") or [""])[0]
    secret = normalize_secret(secret_raw)
    digits = _parse_int((query.get("digits") or [""])[0], "digits", 6, 8, DEFAULT_DIGITS)
    period = _parse_int((query.get("period") or [""])[0], "period", 1, 300, DEFAULT_PERIOD)
    algorithm = (query.get("algorithm") or [DEFAULT_ALGORITHM])[0].strip().upper().replace("-", "")
    if algorithm not in ALGORITHMS:
        raise TotpError("URI_INVALID", "链接中的 algorithm 仅支持 SHA1、SHA256 或 SHA512。")
    label = unquote(parts.path.lstrip("/")).strip()
    issuer = (query.get("issuer") or [""])[0].strip()
    account = label
    if ":" in label:
        left, right = label.split(":", 1)
        if not issuer:
            issuer = left.strip()
        account = right.strip()
    return {
        "secret": secret,
        "digits": digits,
        "period": period,
        "algorithm": algorithm,
        "issuer": issuer[:80],
        "account": account[:120],
    }


def parse_input(text: str) -> dict:
    if not isinstance(text, str):
        raise TotpError("INPUT_EMPTY", "请先输入 2FA 密钥。")
    raw = text.strip()
    if not raw:
        raise TotpError("INPUT_EMPTY", "请先输入 2FA 密钥。")
    if len(raw) > MAX_INPUT_CHARS:
        raise TotpError("INPUT_TOO_LONG", "输入内容过长，请只粘贴 2FA 密钥或 otpauth:// 链接。")
    if raw.lower().startswith("otpauth://"):
        return parse_uri(raw)
    return {
        "secret": normalize_secret(raw),
        "digits": DEFAULT_DIGITS,
        "period": DEFAULT_PERIOD,
        "algorithm": DEFAULT_ALGORITHM,
        "issuer": "",
        "account": "",
    }


def validate_params(digits, period, algorithm) -> tuple:
    try:
        digits_i = int(digits if digits is not None else DEFAULT_DIGITS)
        period_i = int(period if period is not None else DEFAULT_PERIOD)
    except (TypeError, ValueError) as exc:
        raise TotpError("PARAMS_INVALID", "验证码参数无效。") from exc
    if digits_i < 6 or digits_i > 8:
        raise TotpError("PARAMS_INVALID", "验证码位数仅支持 6–8 位。")
    if period_i < 1 or period_i > 300:
        raise TotpError("PARAMS_INVALID", "验证码周期仅支持 1–300 秒。")
    algo = str(algorithm or DEFAULT_ALGORITHM).upper().replace("-", "")
    if algo not in ALGORITHMS:
        raise TotpError("PARAMS_INVALID", "仅支持 SHA1、SHA256 或 SHA512 算法。")
    return digits_i, period_i, algo


def generate(secret: str, digits: int = DEFAULT_DIGITS, period: int = DEFAULT_PERIOD,
             algorithm: str = DEFAULT_ALGORITHM, at: float | None = None) -> dict:
    digits, period, algorithm = validate_params(digits, period, algorithm)
    timestamp = time.time() if at is None else float(at)
    counter = int(timestamp // period)
    key = decode_secret(secret)
    digest = hmac.new(key, struct.pack(">Q", counter), ALGORITHMS[algorithm]).digest()
    offset = digest[-1] & 0x0F
    binary = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    code = str(binary % (10 ** digits)).zfill(digits)
    elapsed_ms = int(round((timestamp - counter * period) * 1000))
    period_ms = period * 1000
    server_now_ms = int(round(timestamp * 1000))
    return {
        "code": code,
        "digits": digits,
        "period": period,
        "algorithm": algorithm,
        "counter": counter,
        "secretMasked": mask_secret(secret),
        "periodMs": period_ms,
        "remainingMs": max(0, period_ms - elapsed_ms),
        "serverNow": server_now_ms,
        "expiresAt": (counter + 1) * period_ms,
    }


def code_for_input(text: str, at: float | None = None) -> dict:
    parsed = parse_input(text)
    result = generate(parsed["secret"], parsed["digits"], parsed["period"], parsed["algorithm"], at)
    result["issuer"] = parsed["issuer"]
    result["account"] = parsed["account"]
    return result


def inspect_input(text: str) -> dict:
    """Parse an input into normalized account parameters (secret included; Node stores it)."""
    parsed = parse_input(text)
    parsed["secretMasked"] = mask_secret(parsed["secret"])
    return parsed


def code_for_params(secret: str, digits=DEFAULT_DIGITS, period=DEFAULT_PERIOD,
                    algorithm=DEFAULT_ALGORITHM, at: float | None = None) -> dict:
    normalized = normalize_secret(secret)
    result = generate(normalized, digits, period, algorithm, at)
    result["issuer"] = ""
    result["account"] = ""
    return result
