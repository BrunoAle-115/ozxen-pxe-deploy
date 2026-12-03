# PXE Deploy & Burn-in Server

Orquestador completo para laboratorio/producción:
1. **ProxyDHCP (`dnsmasq`) + `iPXE`**: convive en una red LAN no administrada sin chocar con el router DHCP.
2. **Fase 1 — Burn-in Test 12h**: arranca Alpine Linux en RAM por PXE, estresa RAM (`stress-ng`) + verifica `smartctl`, reporta progreso en vivo al Panel Web y reinicia al aprobar (`PASS`).
3. **Fase 2 — Despliegue Windows 11 26H2 (Con/Sin Office) en Modo Auditoría**: sin crear usuarios (`<Reseal><Mode>Audit</Mode></Reseal>`).
4. **Licenciamiento OEM híbrido + Verificación Online + Sysprep OOBE**:
   - Usa la clave OEM de BIOS/UEFI (`OA3xOriginalProductKey` / `MSDM`) si existe; si no, reclama **1 clave libre** del inventario en el Panel Web.
   - Activa con internet (`slmgr /ato`), verifica `LicenseStatus = 1` (100% Licenciado) y ejecuta `sysprep /oobe /shutdown` para dejar el equipo como nuevo en la pantalla de selección de país.

---

## Opción 1: Despliegue en Producción (Ubuntu Server 22.04 / 24.04)

Copia la carpeta `pxe-deploy-server` al Mini-PC con Ubuntu Server y ejecuta:

```bash
sudo bash pxe/setup-ubuntu.sh
```

Esto instala y configura automáticamente:
- `dnsmasq` en modo **ProxyDHCP** + TFTP (`ipxe.efi` y `undionly.kpxe`).
- `pxe-deploy-panel.service` en el puerto `8080`.

Luego abre en tu navegador: `http://<IP_DEL_SERVER>:8080`.

---

## Opción 2: Pruebas Locales en Windows / Docker Desktop

### Con Docker Desktop (Windows):
```powershell
docker compose up -d --build panel
```
Abre `http://localhost:8080`.
*(Nota: En Windows, Docker Desktop corre dentro de una VM con NAT, por lo que los broadcasts UDP de ProxyDHCP no atraviesan hacia la LAN física; para PXE real en red usa Ubuntu Server.)*

### Con Python directo en Windows:
```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\uvicorn app.main:app --host 0.0.0.0 --port 8080
```

---

## Integración en tus imágenes de Windows 11 26H2
1. Copia `agents/windows/audit-verify.ps1` dentro de `C:\Deploy\audit-verify.ps1` en tu imagen maestra (o en `$OEM$\$1\Deploy\audit-verify.ps1` dentro del instalador).
2. Usa `agents/windows/autounattend-audit.xml` ajustando `ServerUrl` con la IP de tu Mini-Server.
3. Al instalar, Windows entrará directo a **Audit Mode** sin crear usuarios, inyectará/verificará la licencia OEM con internet, reportará `100% Licenciado` al Panel Web y ejecutará `sysprep /oobe /shutdown`.
