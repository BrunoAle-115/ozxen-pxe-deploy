import csv
import io
import json
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.db import (
    claim_oem_key,
    get_conn,
    get_settings,
    init_db,
    normalize_mac,
    update_settings,
    upsert_device,
    utc_now,
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DIST_DIR = BASE_DIR.parent / "frontend" / "dist"

app = FastAPI(title="OZXEN PXE Deploy & Burn-in Console", version="2.0.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
if (DIST_DIR / "_astro").exists():
    app.mount("/_astro", StaticFiles(directory=str(DIST_DIR / "_astro")), name="astro")


@app.on_event("startup")
def on_startup() -> None:
    init_db()


# --- Pydantic Models ---
class BurninStartReq(BaseModel):
    mac: str
    serial: str = ""
    model: str = ""
    ram_gb: float = 0


class BurninHeartbeatReq(BaseModel):
    mac: str
    progress_pct: int = 0
    log_tail: str = ""
    kvm_screen: str = ""


class BurninFinishReq(BaseModel):
    mac: str
    passed: bool
    log: str = ""
    tests_report: list[dict] = []


class LicenseClaimReq(BaseModel):
    mac: str
    serial: str = ""
    edition: str = "Win11Pro"


class AuditReportReq(BaseModel):
    mac: str
    serial: str = ""
    model: str = ""
    license_source: str = ""  # bios_msdm | pool_oem
    license_key_masked: str = ""
    windows_licensed: bool = False
    license_status_text: str = ""
    office_status_text: str = ""
    notes: str = ""


class KeyImportReq(BaseModel):
    keys_text: str
    edition: str = "Win11Pro"


class ProfileReq(BaseModel):
    image_profile: str


class AssetTagReq(BaseModel):
    asset_tag: str


class SettingsReq(BaseModel):
    burnin_hours: Optional[str] = None
    auto_sysprep: Optional[str] = None
    default_profile: Optional[str] = None
    server_ip: Optional[str] = None
    server_port: Optional[str] = None
    cpu_pl1_mw: Optional[str] = None
    cpu_pl2_mw: Optional[str] = None
    cpu_tau_sec: Optional[str] = None
    disable_pxe_after: Optional[str] = None
    disable_wol_after: Optional[str] = None


# --- UI & Health ---
@app.get("/")
def serve_index():
    astro_index = DIST_DIR / "index.html"
    if astro_index.exists():
        return FileResponse(str(astro_index))
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/ozxen-logo.png")
def serve_logo():
    dist_logo = DIST_DIR / "ozxen-logo.png"
    if dist_logo.exists():
        return FileResponse(str(dist_logo))
    return FileResponse(str(STATIC_DIR / "ozxen-logo.png"))


@app.get("/favicon.svg")
@app.get("/favicon.ico")
def serve_favicon():
    dist_fav = DIST_DIR / "favicon.svg"
    if dist_fav.exists():
        return FileResponse(str(dist_fav), media_type="image/svg+xml")
    return FileResponse(str(STATIC_DIR / "ozxen-logo.png"))


@app.get("/api/health")
def health():
    return {"status": "ok", "time": utc_now()}


# --- Dashboard API ---
@app.get("/api/dashboard")
def get_dashboard():
    with get_conn() as conn:
        devices = [dict(r) for r in conn.execute("SELECT * FROM devices ORDER BY updated_at DESC").fetchall()]
        keys = [dict(r) for r in conn.execute("SELECT id, edition, status, assigned_mac, assigned_serial, assigned_at, substr(product_key, length(product_key)-4, 5) AS last5 FROM oem_keys ORDER BY id DESC").fetchall()]
        key_counts = {
            "available": sum(1 for k in keys if k["status"] == "available"),
            "assigned": sum(1 for k in keys if k["status"] == "assigned"),
            "activated": sum(1 for k in keys if k["status"] == "activated"),
            "total": len(keys),
        }
    return {
        "devices": devices,
        "keys": keys,
        "key_counts": key_counts,
        "settings": get_settings(),
        "server_time": utc_now(),
    }


@app.post("/api/devices/{mac}/profile")
def set_device_profile(mac: str, body: ProfileReq):
    if body.image_profile not in ("win11_office", "win11_no_office"):
        raise HTTPException(status_code=400, detail="Perfil invalido")
    dev = upsert_device(mac, image_profile=body.image_profile)
    return {"ok": True, "device": dev}


@app.post("/api/devices/{mac}/asset-tag")
def set_device_asset_tag(mac: str, body: AssetTagReq):
    dev = upsert_device(mac, asset_tag=body.asset_tag.strip().upper())
    return {"ok": True, "device": dev}


@app.post("/api/devices/{mac}/locate")
def locate_device(mac: str):
    dev = upsert_device(mac, locate_requested=1)
    return {"ok": True, "device": dev}


@app.get("/api/devices/{mac}/commands")
def get_device_commands(mac: str):
    norm_mac = normalize_mac(mac)
    with get_conn() as conn:
        row = conn.execute("SELECT locate_requested FROM devices WHERE mac = ?", (norm_mac,)).fetchone()
        locate = bool(row and row["locate_requested"])
        if locate:
            conn.execute("UPDATE devices SET locate_requested = 0 WHERE mac = ?", (norm_mac,))
    return {"locate": locate}


@app.post("/api/devices/{mac}/reset")
def reset_device(mac: str):
    dev = upsert_device(
        mac,
        phase="new",
        burnin_started_at="",
        burnin_finished_at="",
        burnin_progress_pct=0,
        burnin_log="",
        license_status="",
        office_status="",
        notes="Reseteado manualmente",
    )
    return {"ok": True, "device": dev}


@app.delete("/api/devices/{mac}")
def delete_device(mac: str):
    norm_mac = normalize_mac(mac)
    with get_conn() as conn:
        conn.execute("DELETE FROM devices WHERE mac = ?", (norm_mac,))
    return {"ok": True}


@app.post("/api/keys/import")
def import_keys(body: KeyImportReq):
    raw_lines = [line.strip() for line in body.keys_text.splitlines() if line.strip()]
    added = 0
    skipped = 0
    now = utc_now()
    with get_conn() as conn:
        for line in raw_lines:
            # Soporta:
            # 1) "SERIAL,CLAVE" o "SERIAL,CLAVE,EDICION" (pre-asignada al case por Serial)
            # 2) "CLAVE" o "CLAVE,EDICION" (pool general libre)
            parts = [p.strip() for p in line.split(",") if p.strip()]
            if len(parts) >= 2 and "-" in parts[1] and len(parts[1]) >= 20:
                serial_val = parts[0].upper()
                key_val = parts[1].upper()
                edition = parts[2] if len(parts) > 2 else body.edition
                status = "reserved"
            else:
                serial_val = ""
                key_val = parts[0].upper()
                edition = parts[1] if len(parts) > 1 else body.edition
                status = "available"

            if len(key_val) < 10:
                skipped += 1
                continue
            try:
                conn.execute(
                    "INSERT INTO oem_keys (product_key, edition, status, assigned_serial, created_at) VALUES (?, ?, ?, ?, ?)",
                    (key_val, edition, status, serial_val, now),
                )
                added += 1
            except Exception:
                skipped += 1
    return {"ok": True, "added": added, "skipped": skipped}


@app.delete("/api/keys/{key_id}")
def delete_key(key_id: int):
    with get_conn() as conn:
        conn.execute("DELETE FROM oem_keys WHERE id = ? AND status IN ('available', 'reserved')", (key_id,))
    return {"ok": True}


@app.post("/api/settings")
def save_settings(body: SettingsReq):
    updates = {k: v for k, v in body.model_dump().items() if v is not None}
    return {"ok": True, "settings": update_settings(updates)}


# --- Burn-in Phase 1 Endpoints ---
@app.post("/api/burnin/start")
def burnin_start(body: BurninStartReq):
    settings = get_settings()
    dev = upsert_device(
        body.mac,
        serial=body.serial,
        model=body.model,
        ram_gb=body.ram_gb,
        phase="burnin_running",
        burnin_started_at=utc_now(),
        burnin_finished_at="",
        burnin_progress_pct=0,
        burnin_log="Iniciando Burn-in Test de RAM y SMART...",
        image_profile=settings.get("default_profile", "win11_office"),
    )
    return {"ok": True, "burnin_hours": settings.get("burnin_hours", "12"), "device": dev}


@app.post("/api/burnin/heartbeat")
def burnin_heartbeat(body: BurninHeartbeatReq):
    norm_mac = normalize_mac(body.mac)
    fields = {
        "phase": "burnin_running",
        "burnin_progress_pct": max(0, min(100, body.progress_pct)),
        "burnin_log": _clean_log(body.log_tail)[-4000:],
    }
    if body.kvm_screen:
        fields["kvm_screen"] = _clean_log(body.kvm_screen)[-4000:]
    dev = upsert_device(norm_mac, **fields)
    locate = bool(dev.get("locate_requested"))
    if locate:
        upsert_device(norm_mac, locate_requested=0)
    return {"ok": True, "locate": locate, "device": dev}


def _clean_log(raw: str) -> str:
    # Limpiar backspaces de spinners de memtester (\b/\b-\b\\)
    import re
    cleaned = re.sub(r".\x08", "", raw or "")
    return cleaned.replace("\x08", "")


@app.post("/api/burnin/finish")
def burnin_finish(body: BurninFinishReq):
    phase = "burnin_pass" if body.passed else "burnin_fail"
    pct = 100 if body.passed else 0
    dev = upsert_device(
        body.mac,
        phase=phase,
        burnin_finished_at=utc_now(),
        burnin_progress_pct=pct,
        burnin_log=_clean_log(body.log)[-8000:],
        burnin_report_json=json.dumps(body.tests_report, ensure_ascii=False),
    )
    return {"ok": True, "device": dev}


@app.get("/api/export.csv")
def export_csv():
    with get_conn() as conn:
        devices = conn.execute("SELECT * FROM devices ORDER BY serial ASC, updated_at DESC").fetchall()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Sticker_Inventario", "Serial_BIOS", "MAC", "Modelo", "RAM_GB", "Estado_General",
        "BurnIn_Inicio", "BurnIn_Fin", "Perfil_Imagen",
        "Licencia_Origen", "Licencia_Key", "Licencia_Estado", "Office_Estado", "Actualizado"
    ])
    for d in devices:
        writer.writerow([
            d["asset_tag"], d["serial"], d["mac"], d["model"], d["ram_gb"], d["phase"],
            d["burnin_started_at"], d["burnin_finished_at"], d["image_profile"],
            d["license_source"], d["license_key_masked"], d["license_status"], d["office_status"], d["updated_at"]
        ])
    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=informe_equipos.csv"},
    )


@app.get("/api/report/{mac}", response_class=HTMLResponse)
def device_report_html(mac: str):
    norm_mac = normalize_mac(mac)
    with get_conn() as conn:
        d = conn.execute("SELECT * FROM devices WHERE mac = ?", (norm_mac,)).fetchone()
    if not d:
        raise HTTPException(status_code=404, detail="Equipo no encontrado")
    try:
        tests = json.loads(d["burnin_report_json"] or "[]")
    except Exception:
        tests = []

    rows_html = "".join(
        f"<tr><td>{t.get('name','-')}</td><td>{t.get('detail','-')}</td>"
        f"<td style='font-weight:700;color:{'#10b981' if t.get('status')=='PASS' else '#ef4444'}'>{t.get('status','-')}</td></tr>"
        for t in tests
    ) or "<tr><td colspan='3'>Sin desglose de pruebas registrado aun.</td></tr>"

    return f"""<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"><title>Informe {d['serial'] or d['mac']}</title>
<style>
  body{{font-family:Segoe UI,sans-serif;max-width:820px;margin:30px auto;color:#111;padding:0 16px;}}
  h1{{border-bottom:2px solid #2563eb;padding-bottom:8px;font-size:20px;}}
  .grid{{display:grid;grid-template-columns:1fr 1fr;gap:10px;background:#f8fafc;padding:14px;border:1px solid #cbd5e1;border-radius:8px;margin-bottom:18px;}}
  table{{width:100%;border-collapse:collapse;margin-top:10px;}}
  th,td{{border:1px solid #cbd5e1;padding:8px;text-align:left;font-size:14px;}}
  th{{background:#f1f5f9;}}
  @media print{{.no-print{{display:none;}}}}
</style></head><body>
  <div style="display:flex;justify-content:space-between;align-items:center;">
    <h1>Informe Técnico de Certificación &amp; Licenciamiento</h1>
    <button class="no-print" onclick="window.print()" style="padding:8px 14px;cursor:pointer;">Imprimir / Guardar PDF</button>
  </div>
  <div class="grid">
    <div><strong>Sticker Inventario:</strong> {d['asset_tag'] or 'Sin asignar'}</div>
    <div><strong>N° de Serie (BIOS):</strong> {d['serial'] or 'N/A'}</div>
    <div><strong>MAC:</strong> {d['mac']}</div>
    <div><strong>Modelo:</strong> {d['model'] or 'N/A'}</div>
    <div><strong>Memoria RAM:</strong> {d['ram_gb']} GB</div>
    <div><strong>Estado Final:</strong> {d['phase']}</div>
    <div><strong>Perfil SO:</strong> {d['image_profile']}</div>
    <div><strong>Burn-in Inicio:</strong> {d['burnin_started_at'] or '-'}</div>
    <div><strong>Burn-in Fin:</strong> {d['burnin_finished_at'] or '-'}</div>
    <div><strong>Licencia OEM:</strong> {d['license_key_masked'] or '-'} ({d['license_source'] or '-'})</div>
    <div><strong>Estado Activación:</strong> {d['license_status'] or '-'} | {d['office_status'] or '-'}</div>
  </div>
  <h3>Resultados Burn-in Test (Estilo MemTest / Diagnóstico)</h3>
  <table><thead><tr><th>Prueba</th><th>Detalle</th><th>Resultado</th></tr></thead><tbody>{rows_html}</tbody></table>
  <h3>Log resumido</h3>
  <pre style="background:#f8fafc;border:1px solid #cbd5e1;padding:10px;font-size:12px;white-space:pre-wrap;">{d['burnin_log'] or ''}</pre>
</body></html>"""


# --- Windows Audit Mode & License Phase 2 Endpoints ---
@app.post("/api/license/claim")
def api_claim_license(body: LicenseClaimReq):
    upsert_device(body.mac, serial=body.serial, phase="audit_running")
    key_row = claim_oem_key(body.mac, serial=body.serial, edition=body.edition)
    if not key_row:
        raise HTTPException(status_code=404, detail="No hay claves OEM disponibles en el pool")
    return {
        "ok": True,
        "product_key": key_row["product_key"],
        "edition": key_row["edition"],
    }


@app.post("/api/audit/report")
def api_audit_report(body: AuditReportReq):
    norm_mac = normalize_mac(body.mac)
    settings = get_settings()
    phase = "licensed_ready" if body.windows_licensed else "error"

    kvm_final = (
        f"OZXEN AUDIT & LICENSE AGENT\n"
        f"Serial: {body.serial or 'N/A'} | MAC: {norm_mac}\n"
        f"Windows: {body.license_status_text}\n"
        f"Office:  {body.office_status_text}\n"
        f"Key:     {body.license_key_masked} ({body.license_source})\n"
        f"Status:  {'SYSPREP /OOBE /SHUTDOWN -> READY FOR PACKING' if body.windows_licensed else 'ERROR - CHECK LOG'}"
    )
    dev = upsert_device(
        norm_mac,
        serial=body.serial,
        model=body.model,
        phase=phase,
        license_source=body.license_source,
        license_key_masked=body.license_key_masked,
        license_status=body.license_status_text,
        office_status=body.office_status_text,
        kvm_screen=kvm_final,
        notes=body.notes,
    )

    if body.windows_licensed:
        with get_conn() as conn:
            conn.execute(
                "UPDATE oem_keys SET status = 'activated' WHERE assigned_mac = ?",
                (norm_mac,),
            )

    auto_sysprep = settings.get("auto_sysprep", "true").lower() == "true"
    return {
        "ok": True,
        "auto_sysprep": auto_sysprep and body.windows_licensed,
        "bios_policy": {
            "cpu_pl1_mw": settings.get("cpu_pl1_mw", "20000"),
            "cpu_pl2_mw": settings.get("cpu_pl2_mw", "20000"),
            "cpu_tau_sec": settings.get("cpu_tau_sec", "1"),
            "disable_pxe_after": settings.get("disable_pxe_after", "true").lower() == "true",
            "disable_wol_after": settings.get("disable_wol_after", "true").lower() == "true",
        },
        "device": dev,
    }


# --- Dynamic iPXE Boot Menu ---
@app.get("/ipxe/boot.ipxe", response_class=PlainTextResponse)
def ipxe_menu(request: Request, mac: str = Query(default="")):
    settings = get_settings()
    host = request.headers.get("host", f"{settings.get('server_ip', '192.168.1.50')}:{settings.get('server_port', '8080')}")
    base_url = f"http://{host}"
    burnin_hours = settings.get("burnin_hours", "12")

    dev = None
    if mac:
        dev = upsert_device(mac)

    phase = dev["phase"] if dev else "new"
    serial = dev["serial"] if dev and dev["serial"] else "N/A"
    profile = dev["image_profile"] if dev else settings.get("default_profile", "win11_office")

    # Si ya aprobo burn-in, resaltar Fase 2; si ya esta listo, arrancar disco local por defecto
    default_item = "burnin"
    if phase == "burnin_pass":
        default_item = "win11_office" if profile == "win11_office" else "win11_no_office"
    elif phase == "licensed_ready":
        default_item = "localboot"

    script = f"""#!ipxe
set base_url {base_url}
set mac_addr ${{net0/mac}}

:menu
menu PXE Deploy & Burn-in | MAC: ${{mac_addr}} | Serial: {serial} | Estado: {phase}
item --gap -- ---------------- FASE 1: DIAGNOSTICO ----------------
item burnin          Fase 1: RAM & Disk Burn-in Test ({burnin_hours}h automatico)
item --gap -- ---------------- FASE 2: DESPLIEGUE ----------------
item win11_office    Fase 2A: Windows 11 26H2 + Office 2024 LTSC (Audit Mode)
item win11_no_office Fase 2B: Windows 11 26H2 SIN Office (Audit Mode)
item --gap -- ---------------- SISTEMA ----------------
item localboot       Arrancar desde disco local
item shell           iPXE Shell
choose --default {default_item} --timeout 10000 target && goto ${{target}}

:burnin
echo Iniciando Fase 1: Burn-in Test ({burnin_hours}h) en RAM...
kernel ${{base_url}}/static/boot/alpine/vmlinuz-lts ip=dhcp alpine_repo=http://dl-cdn.alpinelinux.org/alpine/v3.20/main apkovl=${{base_url}}/ipxe/burnin.apkovl.tar.gz server=${{base_url}} mac=${{mac_addr}} hours={burnin_hours}
initrd ${{base_url}}/static/boot/alpine/initramfs-lts
boot

:win11_office
echo Preparando despliegue Win11 26H2 + Office 2024 LTSC (Audit Mode)...
kernel ${{base_url}}/static/boot/wimboot
initrd -n winpeshl.ini ${{base_url}}/ipxe/winpeshl.ini                       winpeshl.ini
initrd -n deploy.cmd   ${{base_url}}/ipxe/deploy.cmd?profile=win11_office    deploy.cmd
initrd -n BCD          ${{base_url}}/static/boot/winpe/boot/bcd              BCD
initrd -n boot.sdi     ${{base_url}}/static/boot/winpe/boot/boot.sdi         boot.sdi
initrd -n boot.wim     ${{base_url}}/static/boot/winpe/sources/boot.wim      boot.wim
boot

:win11_no_office
echo Preparando despliegue Win11 26H2 SIN Office (Audit Mode)...
kernel ${{base_url}}/static/boot/wimboot
initrd -n winpeshl.ini ${{base_url}}/ipxe/winpeshl.ini                       winpeshl.ini
initrd -n deploy.cmd   ${{base_url}}/ipxe/deploy.cmd?profile=win11_no_office deploy.cmd
initrd -n BCD          ${{base_url}}/static/boot/winpe/boot/bcd              BCD
initrd -n boot.sdi     ${{base_url}}/static/boot/winpe/boot/boot.sdi         boot.sdi
initrd -n boot.wim     ${{base_url}}/static/boot/winpe/sources/boot.wim      boot.wim
boot

:localboot
iseq ${{platform}} efi && exit 0 || sanboot --no-describe --drive 0x80 || exit 0

:shell
shell
"""
    return script


@app.get("/ipxe/winpeshl.ini", response_class=PlainTextResponse)
def ipxe_winpeshl():
    return "[LaunchApps]\r\n%SYSTEMROOT%\\System32\\deploy.cmd\r\n"


@app.get("/ipxe/deploy.cmd", response_class=PlainTextResponse)
def ipxe_deploy_cmd(request: Request, profile: str = Query(default="win11_office")):
    if profile not in ("win11_office", "win11_no_office"):
        profile = "win11_office"
    host_ip = request.headers.get("host", "192.168.1.50:8080").split(":")[0]
    return (
        "@echo off\r\n"
        "wpeinit\r\n"
        "set RETRIES=0\r\n"
        ":retry_smb\r\n"
        "set /a RETRIES+=1\r\n"
        f"echo Conectando a \\\\{host_ip}\\images ({profile}) intento %RETRIES%/10...\r\n"
        f"net use Z: \\\\{host_ip}\\images /user:ozxen ozxenpxe /persistent:no >nul 2>&1\r\n"
        f"if exist Z:\\{profile}\\setup.exe goto run_setup\r\n"
        "if %RETRIES% GEQ 10 goto smb_fail\r\n"
        "ping -n 4 127.0.0.1 >nul\r\n"
        "goto retry_smb\r\n"
        ":run_setup\r\n"
        f"Z:\\{profile}\\setup.exe /unattend:Z:\\{profile}\\autounattend.xml\r\n"
        "exit /b 0\r\n"
        ":smb_fail\r\n"
        f"echo ERROR: No se pudo conectar a \\\\{host_ip}\\images despues de 10 intentos.\r\n"
        "pause\r\n"
    )


@app.get("/ipxe/burnin.apkovl.tar.gz")
def ipxe_burnin_apkovl():
    """Genera al vuelo el overlay Alpine Linux para auto-ejecutar burnin-agent.sh al arrancar por PXE."""
    import tarfile

    buf = io.BytesIO()
    agent_path = BASE_DIR.parent / "agents" / "burnin" / "burnin-agent.sh"
    agent_bytes = (agent_path.read_bytes().replace(b"\r\n", b"\n")) if agent_path.exists() else b"#!/bin/sh\necho Missing burnin-agent.sh\n"

    files: dict[str, tuple[bytes, int]] = {
        "etc/apk/repositories": (
            b"http://dl-cdn.alpinelinux.org/alpine/v3.20/main\n"
            b"http://dl-cdn.alpinelinux.org/alpine/v3.20/community\n",
            0o644,
        ),
        "etc/apk/world": (
            b"alpine-base\ncurl\ndmidecode\nsmartmontools\nstress-ng\nmemtester\nethtool\n",
            0o644,
        ),
        "usr/local/bin/burnin-agent.sh": (agent_bytes, 0o755),
        "etc/local.d/99-ozxen-burnin.start": (
            b"#!/bin/sh\n/usr/local/bin/burnin-agent.sh >/dev/tty1 2>&1 &\n",
            0o755,
        ),
    }

    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for arcname, (content, mode) in files.items():
            ti = tarfile.TarInfo(name=arcname)
            ti.size = len(content)
            ti.mode = mode
            tar.addfile(ti, io.BytesIO(content))

        # Symlink /etc/runlevels/default/local -> /etc/init.d/local para que OpenRC ejecute /etc/local.d/*.start
        sl = tarfile.TarInfo(name="etc/runlevels/default/local")
        sl.type = tarfile.SYMTYPE
        sl.linkname = "/etc/init.d/local"
        tar.addfile(sl)

    return Response(content=buf.getvalue(), media_type="application/gzip")
