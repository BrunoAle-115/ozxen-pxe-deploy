import json
import os
import random
import socket
import struct
import subprocess
import time
import urllib.request

PANEL_URL = os.environ.get("PANEL_URL", "http://172.28.0.10:8080")
PROXY_DHCP_IP = os.environ.get("PROXY_DHCP_IP", "172.28.0.11")
SIM_MAC = os.environ.get("SIM_MAC", "02:42:ac:1c:00:99")
SIM_SERIAL = os.environ.get("SIM_SERIAL", "SN-CASE-SIM-01")


def http_json(path: str, payload: dict | None = None):
    url = f"{PANEL_URL}{path}"
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"} if payload is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return resp.read().decode()


def send_pxe_discover():
    print(f"[1/6] Enviando broadcast UDP DHCPDISCOVER (PXEClient + EFI x86-64) con MAC {SIM_MAC}...")
    mac_bytes = bytes(int(b, 16) for b in SIM_MAC.split(":"))
    xid = struct.pack("!I", random.randint(1, 0xFFFFFFFF))

    # Construir paquete BOOTP/DHCPDISCOVER con magic cookie + Option 53 (Discover) + Option 93 (EFI) + Option 60 (PXEClient)
    pkt = bytearray(236)
    pkt[0] = 1  # BOOTREQUEST
    pkt[1] = 1  # Ethernet
    pkt[2] = 6  # HLEN
    pkt[4:8] = xid
    pkt[10:12] = b"\x80\x00"  # Broadcast flag
    pkt[28:34] = mac_bytes

    options = (
        b"\x63\x82\x53\x63"  # DHCP Magic Cookie
        + b"\x35\x01\x01"    # Option 53: DHCPDISCOVER
        + b"\x5d\x02\x00\x07"  # Option 93: Client Arch = EFI x86-64 (7)
        + b"\x3c\x20PXEClient:Arch:00007:UNDI:003016"  # Option 60
        + b"\xff"
    )
    full_pkt = bytes(pkt) + options

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.settimeout(5.0)
    sock.bind(("0.0.0.0", 68))
    sock.sendto(full_pkt, ("255.255.255.255", 67))

    got_proxy = False
    start = time.time()
    while time.time() - start < 4.0:
        try:
            resp, addr = sock.recvfrom(2048)
            sname = resp[44:108].split(b"\x00", 1)[0].decode(errors="ignore")
            bfile = resp[108:236].split(b"\x00", 1)[0].decode(errors="ignore")
            print(f"   -> Respuesta DHCP recibida desde {addr[0]} | bootfile='{bfile}' | sname='{sname}'")
            if addr[0] == PROXY_DHCP_IP or "ipxe.efi" in bfile:
                got_proxy = True
        except socket.timeout:
            break
    sock.close()
    if not got_proxy:
        raise RuntimeError("No se recibio respuesta ProxyDHCP con ipxe.efi")
    print("   [OK] ProxyDHCP respondio sin interferir con el router!")


def download_ipxe_tftp():
    print(f"[2/6] Descargando ipxe.efi por TFTP desde {PROXY_DHCP_IP}...")
    subprocess.run(["tftp", "-m", "binary", PROXY_DHCP_IP, "-c", "get", "ipxe.efi", "/tmp/ipxe.efi"], check=True)
    size = os.path.getsize("/tmp/ipxe.efi")
    print(f"   [OK] ipxe.efi descargado por TFTP ({size} bytes)")


def fetch_ipxe_menu(label: str):
    menu = http_json(f"/ipxe/boot.ipxe?mac={SIM_MAC}")
    default_line = [l for l in menu.splitlines() if l.startswith("choose --default")]
    print(f"   -> Menu iPXE ({label}): {default_line[0] if default_line else 'OK'}")
    return menu


def run_real_burnin():
    print(f"[4/6] Ejecutando Burn-in REAL (memtester + stress-ng) para Serial {SIM_SERIAL}...")
    http_json("/api/burnin/start", {"mac": SIM_MAC, "serial": SIM_SERIAL, "model": "Docker-BIOS-Sim", "ram_gb": 16.0})
    http_json("/api/burnin/heartbeat", {"mac": SIM_MAC, "progress_pct": 50, "log_tail": "Ejecutando memtester 16M + stress-ng..."})

    mem_out = subprocess.run(["memtester", "16M", "1"], capture_output=True, text=True, check=True)
    clean_mem = mem_out.stdout.replace("\x08", "")
    http_json("/api/burnin/heartbeat", {
        "mac": SIM_MAC,
        "progress_pct": 80,
        "log_tail": clean_mem[-1500:],
        "kvm_screen": "root@ozxen-pxe:~# memtester 16M 1\n" + "\n".join(clean_mem.splitlines()[-18:])
    })
    subprocess.run(["stress-ng", "--vm", "1", "--vm-bytes", "32M", "--verify", "--timeout", "4s"], check=True)

    tests = [
        {"name": "MemTest (Patrones RAM)", "detail": "memtester 16M (16 algoritmos) 0 errores", "status": "PASS"},
        {"name": "Burn-in RAM (Simulado 4s)", "detail": "stress-ng --verify OK", "status": "PASS"},
        {"name": "SMART Disco", "detail": "Simulacion Docker OK", "status": "PASS"},
    ]
    res = json.loads(http_json("/api/burnin/finish", {
        "mac": SIM_MAC, "passed": True, "log": mem_out.stdout[-2000:], "tests_report": tests
    }))
    print(f"   [OK] Burn-in finalizado -> Estado: {res['device']['phase']}")


def simulate_audit_and_license():
    print(f"[6/6] Simulando Fase 2 (Audit Mode + Reclamo de Licencia OEM por Serial {SIM_SERIAL})...")
    http_json("/api/keys/import", {"keys_text": f"{SIM_SERIAL},OEM99-SIMUL-ATED0-KEY12-34567", "edition": "Win11Pro"})
    claim = json.loads(http_json("/api/license/claim", {"mac": SIM_MAC, "serial": SIM_SERIAL, "edition": "Win11Pro"}))
    print(f"   -> Clave reclamada por Serial {SIM_SERIAL}: {claim['product_key']}")

    rep = json.loads(http_json("/api/audit/report", {
        "mac": SIM_MAC,
        "serial": SIM_SERIAL,
        "model": "Docker-BIOS-Sim",
        "license_source": "pool_oem",
        "license_key_masked": "*****-34567",
        "windows_licensed": True,
        "license_status_text": "Activado permanente (LicenseStatus=1)",
        "office_status_text": "Office Activado",
        "notes": "Simulacion completa PXE -> Burn-in -> Audit -> Sysprep OOBE"
    }))
    print(f"   [OK] Estado final: {rep['device']['phase']} | auto_sysprep={rep['auto_sysprep']}")


if __name__ == "__main__":
    time.sleep(3)
    send_pxe_discover()
    download_ipxe_tftp()
    print("[3/6] Consultando menu iPXE inicial...")
    fetch_ipxe_menu("Inicial")
    run_real_burnin()
    print("[5/6] Re-consultando menu iPXE post Burn-in (debe cambiar default a win11_office)...")
    menu2 = fetch_ipxe_menu("Post-BurnIn")
    assert "choose --default win11_office" in menu2
    simulate_audit_and_license()
    print("\n=== SIMULACION COMPLETA PXE + PROXYDHCP + BURN-IN + LICENCIA + OOBE EXITOSA ===")
