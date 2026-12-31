"""HMAC-SHA256 attestation signing for human gate approvals and uploads."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
from pathlib import Path
from typing import Any

from openresearchstudio.config import enforce_private_file_mode

MIN_SECRET_LEN = 32


class AttestationService:
    """Signs and verifies tamper-evident human decisions using a dedicated secret."""

    def __init__(self, secret: bytes) -> None:
        if len(secret) < 16:
            raise ValueError("Attestation secret must be at least 16 bytes.")
        self._secret = secret

    @classmethod
    def from_data_dir(cls, data_dir: Path) -> AttestationService:
        env_secret = os.environ.get("ORS_ATTESTATION_SECRET", "").strip()
        if env_secret:
            if len(env_secret) < MIN_SECRET_LEN:
                raise ValueError(
                    f"ORS_ATTESTATION_SECRET must be at least {MIN_SECRET_LEN} characters."
                )
            return cls(env_secret.encode("utf-8"))

        data_dir.mkdir(parents=True, exist_ok=True)
        key_path = data_dir / "attestation.key"
        if key_path.exists():
            raw = key_path.read_text(encoding="utf-8").strip()
            if raw:
                return cls(raw.encode("utf-8"))
        generated = secrets.token_urlsafe(48)
        key_path.write_text(generated, encoding="utf-8")
        enforce_private_file_mode(key_path)
        return cls(generated.encode("utf-8"))

    @property
    def key_fingerprint(self) -> str:
        """Non-secret short fingerprint so UI can detect key rotation."""
        return hashlib.sha256(self._secret).hexdigest()[:12]

    def _canonical_bytes(self, payload: dict[str, Any]) -> bytes:
        return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")

    def sign(self, payload: dict[str, Any]) -> str:
        """Compute hex HMAC-SHA256 signature over canonical JSON payload."""
        return hmac.new(
            self._secret,
            self._canonical_bytes(payload),
            hashlib.sha256,
        ).hexdigest()

    def verify(self, payload: dict[str, Any], signature: str) -> bool:
        """Constant-time signature verification."""
        if not signature:
            return False
        expected = self.sign(payload)
        return hmac.compare_digest(expected, signature)
