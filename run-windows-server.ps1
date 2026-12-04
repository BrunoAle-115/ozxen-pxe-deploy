# Lanzador rapido para Windows Server (Panel Web OZXEN + SMB \\SERVER_IP\images + Firewall)
# Ejecutar en PowerShell como Administrador

param(
    [string]$ImagesPath = ""
)

$ErrorActionPreference = "Stop"
$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not $ImagesPath) {
    $parentDrive = Split-Path -Qualifier $AppDir
    if (Test-Path "$parentDrive\images\win11_office") {
        $ImagesPath = "$parentDrive\images"
    } elseif (Test-Path "$AppDir\images") {
        $ImagesPath = "$AppDir\images"
    }
}

Write-Host "=== 1. Configurando usuario SMB 'ozxen' y recurso compartido 'images' ==="
if ($ImagesPath -and (Test-Path $ImagesPath)) {
    $secPass = ConvertTo-SecureString "ozxenpxe" -AsPlainText -Force
    if (-not (Get-LocalUser -Name "ozxen" -ErrorAction SilentlyContinue)) {
        New-LocalUser -Name "ozxen" -Password $secPass -PasswordNeverExpires -UserMayNotChangePassword | Out-Null
    } else {
        Set-LocalUser -Name "ozxen" -Password $secPass
    }
    if (-not (Get-SmbShare -Name "images" -ErrorAction SilentlyContinue)) {
        New-SmbShare -Name "images" -Path $ImagesPath -ReadAccess "ozxen", "SYSTEM", "Administrators" | Out-Null
    }
    Write-Host "SMB compartido: \\$env:COMPUTERNAME\images -> $ImagesPath (usuario: ozxen / ozxenpxe)"
} else {
    Write-Warning "No se encontro carpeta 'images'. Copia tus imagenes a $AppDir\images y comparte como 'images'."
}

Write-Host "=== 2. Abriendo puertos en Windows Firewall (8080, 445, 67, 69, 4011) ==="
New-NetFirewallRule -DisplayName "OZXEN PXE Panel 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -ErrorAction SilentlyContinue | Out-Null
New-NetFirewallRule -DisplayName "OZXEN PXE TFTP 69" -Direction Inbound -Protocol UDP -LocalPort 69 -Action Allow -ErrorAction SilentlyContinue | Out-Null
New-NetFirewallRule -DisplayName "OZXEN ProxyDHCP 67-4011" -Direction Inbound -Protocol UDP -LocalPort 67,4011 -Action Allow -ErrorAction SilentlyContinue | Out-Null

Write-Host "=== 3. Preparando entorno Python y arrancando Panel Web OZXEN (puerto 8080) ==="
Set-Location $AppDir
if (-not (Test-Path ".venv\Scripts\python.exe")) {
    python -m venv .venv
    .\.venv\Scripts\python -m pip install -r requirements.txt
}

$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike "*Loopback*" -and $_.IPAddress -notlike "169.254.*" } | Select-Object -First 1).IPAddress
$env:PXE_SERVER_IP = $ip
$env:PXE_SERVER_PORT = "8080"
Write-Host "Panel Web disponible en: http://${ip}:8080"
Write-Host "Nota: Para PXE/ProxyDHCP en Windows Server, usa WDS/iVentoy o una VM Ubuntu Server en Hyper-V (Conmutador Externo) con setup-ubuntu.sh."
.\.venv\Scripts\uvicorn app.main:app --host 0.0.0.0 --port 8080
