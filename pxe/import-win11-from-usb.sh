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
SRC_SUBDIR=""
mkdir -p "$MNT_DIR"
for dev in $(lsblk -rpno NAME,FSTYPE | awk '$2=="ntfs" {print $1}'); do
    if mount -o ro "$dev" "$MNT_DIR" 2>/dev/null; then
        if [ -f "$MNT_DIR/sources/install.wim" ] || [ -f "$MNT_DIR/sources/install.esd" ]; then
            USB_DEV="$dev"
            SRC_SUBDIR="$MNT_DIR"
            break
        elif [ -f "$MNT_DIR/images/${PROFILE}/sources/install.wim" ] || [ -f "$MNT_DIR/images/${PROFILE}/sources/install.esd" ]; then
            USB_DEV="$dev"
            SRC_SUBDIR="$MNT_DIR/images/${PROFILE}"
            break
        fi
        umount "$MNT_DIR" || true
    fi
done

if [ -z "$USB_DEV" ]; then
    echo "ERROR: No se encontro ningun pendrive NTFS con sources/install.wim conectado."
    exit 1
fi

echo "Encontrado instalador en $USB_DEV ($SRC_SUBDIR). Copiando a $IMG_DIR (puede tomar varios minutos)..."
mkdir -p "$IMG_DIR" "$WINPE_DIR/boot" "$WINPE_DIR/sources"
rsync -ah --info=progress2 --exclude="System Volume Information" --exclude="\$RECYCLE.BIN" "$SRC_SUBDIR/" "$IMG_DIR/"

# Copiar archivos WinPE para wimboot (busqueda case-insensitive porque Linux distingue mayusculas en NTFS)
BCD_SRC=$(find "$IMG_DIR" -maxdepth 3 -iname "bcd" | grep -i "/boot/" | head -n1)
SDI_SRC=$(find "$IMG_DIR" -maxdepth 3 -iname "boot.sdi" | head -n1)
WIM_SRC=$(find "$IMG_DIR" -maxdepth 3 -iname "boot.wim" | head -n1)
[ -z "$BCD_SRC" ] || [ -z "$SDI_SRC" ] || [ -z "$WIM_SRC" ] && { echo "ERROR: Faltan bcd/boot.sdi/boot.wim en $IMG_DIR"; exit 1; }

cp -f "$BCD_SRC" "$WINPE_DIR/boot/bcd"
cp -f "$SDI_SRC" "$WINPE_DIR/boot/boot.sdi"
cp -f "$WIM_SRC" "$WINPE_DIR/sources/boot.wim"

# Inyectar autounattend-audit.xml y scripts de Audit Mode + Licencia + BIOS
SERVER_IP=$(ip route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -n1)
mkdir -p "$IMG_DIR/sources/\$OEM\$/\$1/Deploy"
cp -f "$APP_DIR/agents/windows/audit-verify.ps1" "$IMG_DIR/sources/\$OEM\$/\$1/Deploy/audit-verify.ps1"
cp -f "$APP_DIR/agents/windows/bios-post-config.ps1" "$IMG_DIR/sources/\$OEM\$/\$1/Deploy/bios-post-config.ps1"
sed "s|http://192.168.1.50:8080|http://${SERVER_IP}:8080|g" \
    "$APP_DIR/agents/windows/autounattend-audit.xml" > "$IMG_DIR/autounattend.xml"

chmod -R a+rX "$IMG_DIR"
umount "$MNT_DIR" || true

# Configurar Samba autenticado (Windows 11 24H2/26H2 bloquea SMB Guest por defecto)
apt-get install -y samba
if ! id ozxen >/dev/null 2>&1; then
    useradd -M -s /usr/sbin/nologin ozxen
fi
printf "ozxenpxe\nozxenpxe\n" | smbpasswd -s -a ozxen

if ! grep -q "\[images\]" /etc/samba/smb.conf; then
cat >> /etc/samba/smb.conf <<EOF

[images]
   path = /srv/pxe/images
   browseable = yes
   read only = yes
   guest ok = no
   valid users = ozxen
EOF
fi
systemctl restart smbd

echo ""
echo "=== LISTO: Perfil '${PROFILE}' importado ==="
echo "Ruta HTTP WinPE: $WINPE_DIR"
echo "Recurso Samba:   \\\\${SERVER_IP}\\images\\${PROFILE}"
