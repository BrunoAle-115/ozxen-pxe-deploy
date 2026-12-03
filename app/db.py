import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DB_PATH = Path(os.environ.get("PXE_DB_PATH", Path(__file__).resolve().parent.parent / "data" / "deploy.db"))


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


def normalize_mac(mac: str) -> str:
    cleaned = mac.strip().lower().replace("-", ":").replace(".", ":")
    if len(cleaned) == 12 and ":" not in cleaned:
        cleaned = ":".join(cleaned[i : i + 2] for i in range(0, 12, 2))
    return cleaned


@contextmanager
def get_conn():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=10000;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS devices (
                mac TEXT PRIMARY KEY,
                serial TEXT DEFAULT '',
                asset_tag TEXT DEFAULT '',
                model TEXT DEFAULT '',
                ram_gb REAL DEFAULT 0,
                phase TEXT NOT NULL DEFAULT 'new',
                image_profile TEXT NOT NULL DEFAULT 'win11_office',
                burnin_started_at TEXT DEFAULT '',
                burnin_finished_at TEXT DEFAULT '',
                burnin_progress_pct INTEGER DEFAULT 0,
                burnin_log TEXT DEFAULT '',
                burnin_report_json TEXT DEFAULT '[]',
                kvm_screen TEXT DEFAULT '',
                license_source TEXT DEFAULT '',
                license_key_masked TEXT DEFAULT '',
                license_status TEXT DEFAULT '',
                office_status TEXT DEFAULT '',
                locate_requested INTEGER DEFAULT 0,
                notes TEXT DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS oem_keys (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_key TEXT NOT NULL UNIQUE,
                edition TEXT NOT NULL DEFAULT 'Win11Pro',
                status TEXT NOT NULL DEFAULT 'available',
                assigned_mac TEXT DEFAULT '',
                assigned_serial TEXT DEFAULT '',
                assigned_at TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )
        # Migracion segura si la BD ya existia sin asset_tag / locate_requested
        existing_cols = {r["name"] for r in conn.execute("PRAGMA table_info(devices)").fetchall()}
        if "asset_tag" not in existing_cols:
            conn.execute("ALTER TABLE devices ADD COLUMN asset_tag TEXT DEFAULT ''")
        if "locate_requested" not in existing_cols:
            conn.execute("ALTER TABLE devices ADD COLUMN locate_requested INTEGER DEFAULT 0")
        if "kvm_screen" not in existing_cols:
            conn.execute("ALTER TABLE devices ADD COLUMN kvm_screen TEXT DEFAULT ''")

        defaults = {
            "burnin_hours": "12",
            "auto_sysprep": "true",
            "default_profile": "win11_office",
            "server_ip": os.environ.get("PXE_SERVER_IP", "192.168.1.50"),
            "server_port": os.environ.get("PXE_SERVER_PORT", "8080"),
            "cpu_pl1_mw": "20000",
            "cpu_pl2_mw": "20000",
            "cpu_tau_sec": "1",
            "disable_pxe_after": "true",
            "disable_wol_after": "true",
        }
        for k, v in defaults.items():
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                (k, v),
            )


def get_settings() -> dict[str, str]:
    with get_conn() as conn:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        return {r["key"]: r["value"] for r in rows}


def update_settings(updates: dict[str, Any]) -> dict[str, str]:
    with get_conn() as conn:
        for k, v in updates.items():
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (str(k), str(v)),
            )
    return get_settings()


def upsert_device(mac: str, **fields: Any) -> dict[str, Any]:
    norm_mac = normalize_mac(mac)
    now = utc_now()
    with get_conn() as conn:
        existing = conn.execute("SELECT * FROM devices WHERE mac = ?", (norm_mac,)).fetchone()
        if not existing:
            conn.execute(
                "INSERT INTO devices (mac, updated_at) VALUES (?, ?)",
                (norm_mac, now),
            )
        if fields:
            allowed = {
                "serial",
                "asset_tag",
                "model",
                "ram_gb",
                "phase",
                "image_profile",
                "burnin_started_at",
                "burnin_finished_at",
                "burnin_progress_pct",
                "burnin_log",
                "burnin_report_json",
                "kvm_screen",
                "license_source",
                "license_key_masked",
                "license_status",
                "office_status",
                "locate_requested",
                "notes",
            }
            cols = [k for k in fields.keys() if k in allowed]
            if cols:
                set_clause = ", ".join(f"{c} = ?" for c in cols) + ", updated_at = ?"
                vals = [fields[c] for c in cols] + [now, norm_mac]
                conn.execute(f"UPDATE devices SET {set_clause} WHERE mac = ?", vals)
        row = conn.execute("SELECT * FROM devices WHERE mac = ?", (norm_mac,)).fetchone()
        return dict(row)


def claim_oem_key(mac: str, serial: str = "", edition: str = "Win11Pro") -> dict[str, Any] | None:
    norm_mac = normalize_mac(mac)
    norm_serial = serial.strip().upper()
    now = utc_now()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE;")
        # 1. Prioridad: clave pre-asignada por Numero de Serie o Sticker de Inventario (asset_tag)
        row = None
        dev_row = conn.execute("SELECT asset_tag FROM devices WHERE mac = ?", (norm_mac,)).fetchone()
        asset_tag = (dev_row["asset_tag"] or "").strip().upper() if dev_row else ""
        placeholder_serials = {"", "TO BE FILLED BY O.E.M.", "DEFAULT STRING", "SYSTEM SERIAL NUMBER", "NONE", "N/A", "00000000", "UNKNOWN"}
        valid_serial = norm_serial if norm_serial not in placeholder_serials else ""
        for candidate in [asset_tag, valid_serial]:
            if candidate:
                row = conn.execute(
                    "SELECT * FROM oem_keys WHERE UPPER(assigned_serial) = ? LIMIT 1",
                    (candidate,),
                ).fetchone()
                if row:
                    break

        # 2. Si no hay por Serial, verificar si ya tiene una asignada a esta MAC (idempotente)
        if not row:
            row = conn.execute(
                "SELECT * FROM oem_keys WHERE assigned_mac = ? AND status IN ('assigned', 'activated') LIMIT 1",
                (norm_mac,),
            ).fetchone()
            if row:
                return dict(row)

        # 3. Si no, tomar la siguiente clave libre del pool
        if not row:
            row = conn.execute(
                "SELECT * FROM oem_keys WHERE status = 'available' AND edition = ? ORDER BY id ASC LIMIT 1",
                (edition,),
            ).fetchone()
        if not row:
            row = conn.execute(
                "SELECT * FROM oem_keys WHERE status = 'available' ORDER BY id ASC LIMIT 1"
            ).fetchone()
        if not row:
            return None

        conn.execute(
            "UPDATE oem_keys SET status = 'assigned', assigned_mac = ?, assigned_serial = COALESCE(NULLIF(?, ''), assigned_serial), assigned_at = ? WHERE id = ?",
            (norm_mac, norm_serial, now, row["id"]),
        )
        masked = f"*****-{row['product_key'].strip()[-5:]}"
        conn.execute(
            "UPDATE devices SET license_source = 'pool_oem', license_key_masked = ?, updated_at = ? WHERE mac = ?",
            (masked, now, norm_mac),
        )
        updated = conn.execute("SELECT * FROM oem_keys WHERE id = ?", (row["id"],)).fetchone()
        return dict(updated)
