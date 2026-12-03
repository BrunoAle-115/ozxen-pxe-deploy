#!/usr/bin/env bash
set -euo pipefail

# Importa tu instalador Windows 11 (desde tu pendrive USB Kingston) al servidor Ubuntu PXE
# Uso: sudo bash pxe/import-win11-from-usb.sh [win11_office|win11_no_office]

PROFILE="${1:-win11_office}"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IMG_DIR="/srv/pxe/images/${PROFILE}"
WINPE_DIR="${APP_DIR}/app/static/boot/winpe"
MNT_DIR="/mnt/win11_usb"

if [ "$(id -u)" -ne 0 ]; then
    echo "Ejecuta como root: sudo bash pxe/import-win11-from-usb.sh ${PROFILE}"
    exit 1
fi

echo "Buscando particion NTFS con sources/install.wim..."
USB_DEV=""
mkdir -p "$MNT_DIR"
for dev in $(lsblk -rpno NAME,FSTYPE | awk '$2=="ntfs" {print $1}'); do
    if mount -o ro "$dev" "$MNT_DIR" 2>/dev/null; then
        if [ -f "$MNT_DIR/sources/install.wim" ] || [ -f "$MNT_DIR/sources/install.esd" ]; then
            USB_DEV="$dev"
            break
        fi
        umount "$MNT_DIR" || true
    fi
done

if [ -z "$USB_DEV" ]; then
    echo "ERROR: No se encontro ningun pendrive NTFS con sources/install.wim conectado."
    exit 1
fi

echo "Encontrado instalador en $USB_DEV. Copiando a $IMG_DIR (puede tomar varios minutos)..."
mkdir -p "$IMG_DIR" "$WINPE_DIR/boot" "$WINPE_DIR/sources"
rsync -ah --info=progress2 "$MNT_DIR/" "$IMG_DIR/"

# Copiar archivos WinPE para wimboot
cp -f "$IMG_DIR/boot/bcd" "$WINPE_DIR/boot/bcd"
cp -f "$IMG_DIR/boot/boot.sdi" "$WINPE_DIR/boot/boot.sdi"
cp -f "$IMG_DIR/sources/boot.wim" "$WINPE_DIR/sources/boot.wim"

# Inyectar autounattend-audit.xml y scripts de Audit Mode + Licencia + BIOS
SERVER_IP=$(ip route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -n1)
mkdir -p "$IMG_DIR/sources/\$OEM\$/\$1/Deploy"
cp -f "$APP_DIR/agents/windows/audit-verify.ps1" "$IMG_DIR/sources/\$OEM\$/\$1/Deploy/audit-verify.ps1"
cp -f "$APP_DIR/agents/windows/bios-post-config.ps1" "$IMG_DIR/sources/\$OEM\$/\$1/Deploy/bios-post-config.ps1"
sed "s|http://192.168.1.50:8080|http://${SERVER_IP}:8080|g" \
    "$APP_DIR/agents/windows/autounattend-audit.xml" > "$IMG_DIR/autounattend.xml"

umount "$MNT_DIR" || true

# Configurar Samba (solo lectura) para que WinPE monte \\SERVER_IP\images
apt-get install -y samba
if ! grep -q "\[images\]" /etc/samba/smb.conf; then
cat >> /etc/samba/smb.conf <<EOF

[images]
   path = /srv/pxe/images
   browseable = yes
   read only = yes
   guest ok = yes
EOF
systemctl restart smbd
fi

echo ""
echo "=== LISTO: Perfil '${PROFILE}' importado ==="
echo "Ruta HTTP WinPE: $WINPE_DIR"
echo "Recurso Samba:   \\\\${SERVER_IP}\\images\\${PROFILE}"
