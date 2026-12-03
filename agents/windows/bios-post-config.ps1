# Post-configuracion de BIOS, CPU Power Limit y Bloqueo de PXE / Wake-on-LAN
# Se ejecuta automaticamente en Audit Mode antes de Sysprep /oobe /shutdown
param(
    [int]$CpuPl1Mw = 20000,
    [int]$CpuPl2Mw = 20000,
    [int]$CpuTauSec = 1,
    [bool]$DisablePxe = $true,
    [bool]$DisableWol = $true
)

$ErrorActionPreference = "Continue"
Write-Host "=== Aplicando Politica BIOS / Energia / Red ==="

# 1. Desactivar Wake on LAN en todos los adaptadores de red fisicos de Windows (Universal)
if ($DisableWol) {
    Write-Host "Desactivando Wake-on-LAN en adaptadores de red Windows..."
    Get-NetAdapter -Physical -ErrorAction SilentlyContinue | ForEach-Object {
        Disable-NetAdapterPowerManagement -Name $_.Name -WakeOnMagicPacket -WakeOnPattern -ErrorAction SilentlyContinue
        Set-NetAdapterAdvancedProperty -Name $_.Name -RegistryKeyword "*WakeOnMagicPacket" -RegistryValue "0" -ErrorAction SilentlyContinue
        Set-NetAdapterAdvancedProperty -Name $_.Name -RegistryKeyword "*WakeOnPattern" -RegistryValue "0" -ErrorAction SilentlyContinue
    }
}

# 2. Priorizar Windows Boot Manager y deshabilitar entradas PXE/IPv4/IPv6 en UEFI NVRAM (Universal UEFI)
if ($DisablePxe) {
    Write-Host "Priorizando Windows Boot Manager en UEFI ({fwbootmgr})..."
    & bcdedit.exe /set "{fwbootmgr}" displayorder "{bootmgr}" /addfirst 2>$null | Out-Null
}

# 3. Herramienta AMI Aptio (SCEWIN_64.exe en C:\Deploy\tools\SCEWIN_64.exe)
# Permite cambiar NVRAM de BIOS: CPU PL1 (40000->20000), Time Window (10->1), PXE Boot y Wake-on-LAN
$scewin = "C:\Deploy\tools\SCEWIN_64.exe"
if (Test-Path $scewin) {
    Write-Host "Detectado SCEWIN_64.exe (AMI BIOS). Exportando NVRAM..."
    $nvram = "C:\Deploy\nvram_bios.txt"
    & $scewin /o /s $nvram | Out-Null
    if (Test-Path $nvram) {
        $content = Get-Content $nvram -Raw
        # CPU Power Limit 1 & 2 Override (mW) y Time Window (s)
        $content = $content -replace '(?ms)(Setup Question\s*=\s*Power Limit 1 Override.*?Value\s*=\s*<)\d+(>)', "`${1}$CpuPl1Mw`$2"
        $content = $content -replace '(?ms)(Setup Question\s*=\s*Power Limit 2 Override.*?Value\s*=\s*<)\d+(>)', "`${1}$CpuPl2Mw`$2"
        $content = $content -replace '(?ms)(Setup Question\s*=\s*Power Limit 1 Time Window.*?Value\s*=\s*<)\d+(>)', "`${1}$CpuTauSec`$2"
        if ($DisablePxe) {
            $content = $content -replace '(?ms)(Setup Question\s*=\s*(?:Network Stack|IPv4 PXE Support|IPv6 PXE Support).*?Options\s*=\s*)\*?\[([0-9A-Fa-f]+)\]Disabled', "`${1}*[`$2]Disabled"
        }
        if ($DisableWol) {
            $content = $content -replace '(?ms)(Setup Question\s*=\s*Wake on LAN.*?Options\s*=\s*)\*?\[([0-9A-Fa-f]+)\]Disabled', "`${1}*[`$2]Disabled"
        }
        Set-Content -Path $nvram -Value $content -Encoding ASCII
        Write-Host "Importando NVRAM modificada con SCEWIN_64.exe..."
        & $scewin /i /s $nvram | Out-Null
    }
}

# 4. Soporte corporativo Lenovo WMI / Dell CCTK / HP BCU (si estan presentes)
$cs = Get-CimInstance Win32_ComputerSystem
if ($cs.Manufacturer -like "*Lenovo*") {
    $lenovo = Get-WmiObject -Namespace root\wmi -Class Lenovo_SetBiosSetting -ErrorAction SilentlyContinue
    if ($lenovo) {
        if ($DisableWol) { $lenovo.SetBiosSetting("WakeOnLAN,Disable") | Out-Null }
        if ($DisablePxe) { $lenovo.SetBiosSetting("NetworkBoot,Disable") | Out-Null }
        (Get-WmiObject -Namespace root\wmi -Class Lenovo_SaveBiosSettings -ErrorAction SilentlyContinue).SaveBiosSettings() | Out-Null
    }
}

$cctk = "C:\Deploy\tools\cctk.exe"
if (Test-Path $cctk) {
    if ($DisableWol) { & $cctk --WakeOnLan=Disable | Out-Null }
    if ($DisablePxe) { & $cctk --UefiNwStack=Disable | Out-Null }
}

$bcu = "C:\Deploy\tools\BiosConfigUtility64.exe"
if (Test-Path $bcu) {
    $bcuCfg = "C:\Deploy\hp_bios.txt"
    $lines = @("BIOSConfig 1.0")
    if ($DisableWol) { $lines += "Wake On LAN`n`t*Disable" }
    if ($DisablePxe) { $lines += "PXE Internal NIC boot`n`t*Disable" }
    Set-Content -Path $bcuCfg -Value ($lines -join "`n") -Encoding ASCII
    & $bcu /set:$bcuCfg | Out-Null
}

Write-Host "=== Politica BIOS / Red aplicada ==="
