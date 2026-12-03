# Agente Fase 2: Ejecutado automaticamente en Windows 11 Audit Mode
# 1. Detecta MAC y Serial
# 2. Usa clave OEM en BIOS (MSDM/OA3) si existe; si no, reclama 1 clave OEM libre del Panel Web
# 3. Activa Windows por internet (slmgr /ato) y verifica LicenseStatus == 1 (100% Licenciado)
# 4. Verifica Office 2024 LTSC si corresponde
# 5. Reporta al Panel Web y, si auto_sysprep=true, ejecuta sysprep /oobe /shutdown (deja como nuevo sin usuarios)

param(
    [string]$ServerUrl = "http://192.168.1.50:8080",
    [string]$Edition = "Win11Pro"
)

$ErrorActionPreference = "Stop"
$logFile = "C:\Deploy\audit-verify.log"
New-Item -ItemType Directory -Path "C:\Deploy" -Force | Out-Null
Start-Transcript -Path $logFile -Force

function Get-PrimaryMac {
    # Priorizar Ethernet cableado (misma MAC usada en PXE) antes que Wi-Fi
    $eth = Get-NetAdapter | Where-Object {
        $_.Status -eq 'Up' -and $_.HardwareInterface -eq $true -and $_.PhysicalMediaType -eq '802.3' -and $_.InterfaceDescription -notlike '*Wi-Fi*' -and $_.InterfaceDescription -notlike '*Wireless*'
    } | Select-Object -First 1
    if ($eth) { return $eth.MacAddress.Replace("-", ":").ToLower() }
    $nic = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and $_.HardwareInterface -eq $true } | Select-Object -First 1
    if ($nic) { return $nic.MacAddress.Replace("-", ":").ToLower() }
    return "00:00:00:00:00:00"
}

function Wait-Internet {
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $resp = Invoke-RestMethod -Uri "$ServerUrl/api/health" -TimeoutSec 3
            if ($resp.status -eq "ok") {
                # Verificar tambien salida DNS a servidores de activacion Microsoft
                if (Resolve-DnsName -Name "activation.sls.microsoft.com" -ErrorAction SilentlyContinue) {
                    return $true
                }
            }
        } catch {}
        Start-Sleep -Seconds 3
    }
    return $false
}

try {
    Write-Host "=== Esperando conectividad con servidor $ServerUrl ==="
    if (-not (Wait-Internet)) {
        throw "No hay conexion con el Panel Web en $ServerUrl"
    }

    $mac = Get-PrimaryMac
    $cs = Get-CimInstance Win32_ComputerSystem
    $bios = Get-CimInstance Win32_BIOS
    $serial = $bios.SerialNumber.Trim()
    $model = "$($cs.Manufacturer) $($cs.Model)".Trim()

    Write-Host "MAC: $mac | Serial: $serial | Modelo: $model"

    # 1. Revisar si ya tiene licencia OEM grabada en BIOS (OA3 / MSDM)
    $sls = Get-CimInstance -ClassName SoftwareLicensingService
    $biosKey = $sls.OA3xOriginalProductKey
    $licenseSource = ""
    $keyMasked = ""

    if (-not [string]::IsNullOrWhiteSpace($biosKey)) {
        Write-Host "Clave OEM detectada en BIOS/UEFI (MSDM): *****-$($biosKey.Substring($biosKey.Length - 5))"
        $licenseSource = "bios_msdm"
        $keyMasked = "*****-$($biosKey.Substring($biosKey.Length - 5))"
        & cscript.exe //nologo "$env:SystemRoot\System32\slmgr.vbs" /ipk $biosKey | Out-Null
    }
    else {
        Write-Host "Sin clave en BIOS. Solicitando clave OEM al pool del Panel Web..."
        $claimBody = @{ mac = $mac; serial = $serial; edition = $Edition } | ConvertTo-Json
        $claimResp = Invoke-RestMethod -Uri "$ServerUrl/api/license/claim" -Method Post -ContentType "application/json" -Body $claimBody
        $poolKey = $claimResp.product_key
        $licenseSource = "pool_oem"
        $keyMasked = "*****-$($poolKey.Substring($poolKey.Length - 5))"
        Write-Host "Clave OEM asignada: $keyMasked. Instalando..."
        & cscript.exe //nologo "$env:SystemRoot\System32\slmgr.vbs" /ipk $poolKey | Out-Null
        Start-Sleep -Seconds 3
    }

    # 2. Activar Windows online (con reintentos)
    $winLicensed = $false
    $statusText = "No activado"
    for ($try = 1; $try -le 3; $try++) {
        Write-Host "Intentando activacion online (intento $try/3)..."
        & cscript.exe //nologo "$env:SystemRoot\System32\slmgr.vbs" /ato | Out-Null
        Start-Sleep -Seconds 5

        $winProd = Get-CimInstance SoftwareLicensingProduct | Where-Object {
            $_.ApplicationID -eq "55c92734-d682-4d71-983e-d6ec3f16059f" -and $_.PartialProductKey
        } | Select-Object -First 1

        if ($winProd -and $winProd.LicenseStatus -eq 1) {
            $winLicensed = $true
            $statusText = "Activado permanente (LicenseStatus=1)"
            break
        } elseif ($winProd) {
            $statusText = "LicenseStatus=$($winProd.LicenseStatus)"
        }
    }

    # 3. Revisar estado de Office (si esta instalado)
    $officeProd = Get-CimInstance SoftwareLicensingProduct | Where-Object {
        $_.Name -like "*Office*" -and $_.PartialProductKey
    } | Select-Object -First 1
    $officeStatus = if ($officeProd) {
        if ($officeProd.LicenseStatus -eq 1) { "Office Activado" } else { "Office Status=$($officeProd.LicenseStatus)" }
    } else {
        "Sin Office"
    }

    Write-Host "Resultado Windows: $winLicensed ($statusText) | Office: $officeStatus"

    # 4. Reportar al Panel Web
    $reportBody = @{
        mac                 = $mac
        serial              = $serial
        model               = $model
        license_source      = $licenseSource
        license_key_masked  = $keyMasked
        windows_licensed    = $winLicensed
        license_status_text = $statusText
        office_status_text  = $officeStatus
        notes               = "Verificado en Audit Mode"
    } | ConvertTo-Json

    $reportResp = Invoke-RestMethod -Uri "$ServerUrl/api/audit/report" -Method Post -ContentType "application/json" -Body $reportBody

    # 5. Si quedo 100% licenciado y auto_sysprep esta activo -> Aplicar BIOS/Red + Sysprep OOBE
    if ($reportResp.auto_sysprep -eq $true) {
        $biosScript = "C:\Deploy\bios-post-config.ps1"
        if (Test-Path $biosScript) {
            $pol = $reportResp.bios_policy
            & $biosScript -CpuPl1Mw ([int]$pol.cpu_pl1_mw) -CpuPl2Mw ([int]$pol.cpu_pl2_mw) -CpuTauSec ([int]$pol.cpu_tau_sec) -DisablePxe ([bool]$pol.disable_pxe_after) -DisableWol ([bool]$pol.disable_wol_after)
        }
        Write-Host "Limpiando unattend.xml en cache para evitar bucle en Audit Mode..."
        Remove-Item "$env:SystemRoot\Panther\unattend.xml" -Force -ErrorAction SilentlyContinue
        Remove-Item "$env:SystemRoot\Panther\Unattend\*" -Force -ErrorAction SilentlyContinue
        Remove-Item "$env:SystemRoot\System32\Sysprep\unattend.xml" -Force -ErrorAction SilentlyContinue

        Write-Host "Equipo 100% licenciado. Ejecutando Sysprep /oobe /shutdown /quiet en 10 segundos..."
        Start-Sleep -Seconds 10
        Stop-Transcript
        $sp = Start-Process -FilePath "$env:SystemRoot\System32\Sysprep\sysprep.exe" -ArgumentList "/oobe /shutdown /quiet" -Wait -PassThru
        if ($sp.ExitCode -ne 0) {
            $errBody = @{
                mac = $mac; serial = $serial; windows_licensed = $false
                license_status_text = "Sysprep Error $($sp.ExitCode)"
                notes = "Sysprep fallo con codigo $($sp.ExitCode). Revisar C:\Windows\System32\Sysprep\Panther\setuperr.log"
            } | ConvertTo-Json
            Invoke-RestMethod -Uri "$ServerUrl/api/audit/report" -Method Post -ContentType "application/json" -Body $errBody | Out-Null
            throw "Sysprep fallo con codigo $($sp.ExitCode)"
        }
    } else {
        Write-Host "Listo en Audit Mode (auto_sysprep=$($reportResp.auto_sysprep), licensed=$winLicensed)."
        Stop-Transcript
    }
}
catch {
    Write-Error "ERROR en Audit Mode: $_"
    try {
        $errBody = @{
            mac = (Get-PrimaryMac)
            windows_licensed = $false
            license_status_text = "Error"
            notes = "$_"
        } | ConvertTo-Json
        Invoke-RestMethod -Uri "$ServerUrl/api/audit/report" -Method Post -ContentType "application/json" -Body $errBody | Out-Null
    } catch {}
    Stop-Transcript
    exit 1
}
