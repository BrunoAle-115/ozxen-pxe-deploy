#!/usr/bin/env bash
set -euo pipefail

# Instalador automatico para Ubuntu Server 22.04 / 24.04
# Configura: Panel Web (FastAPI) + dnsmasq ProxyDHCP + binarios iPXE/wimboot

if [ "$(id -u)" -ne 0 ]; then
    echo "Ejecuta como root: sudo bash pxe/setup-ubuntu.sh"
    exit 1
fi

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IFACE=$(ip route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}' | head -n1)
SERVER_IP=$(ip -4 addr show "$IFACE" | awk '/inet / {print $2}' | cut -d/ -f1 | head -n1)
SUBNET_IP=$(echo "$SERVER_IP" | awk -F. '{printf "%s.%s.%s.0", $1, $2, $3}')

echo "=== Detectado: Interfaz=$IFACE | IP=$SERVER_IP | Subred=$SUBNET_IP ==="

apt-get update
apt-get install -y dnsmasq ipxe python3-venv python3-pip curl wget udpcast rsync

# 1. Copiar binarios iPXE oficiales (sin menu externo) y descargar wimboot + Alpine netboot
mkdir -p /srv/pxe/tftp "$APP_DIR/app/static/boot/alpine" "$APP_DIR/app/static/boot/winpe"
cp -f /usr/lib/ipxe/ipxe.efi /srv/pxe/tftp/ipxe.efi
cp -f /usr/lib/ipxe/undionly.kpxe /srv/pxe/tftp/undionly.kpxe
wget -qO "$APP_DIR/app/static/boot/wimboot" https://github.com/ipxe/wimboot/releases/latest/download/wimboot
wget -qO "$APP_DIR/app/static/boot/alpine/vmlinuz-lts" https://dl-cdn.alpinelinux.org/alpine/v3.20/releases/x86_64/netboot/vmlinuz-lts
wget -qO "$APP_DIR/app/static/boot/alpine/initramfs-lts" https://dl-cdn.alpinelinux.org/alpine/v3.20/releases/x86_64/netboot/initramfs-lts

# 1b. Script de auto-captura de IP/Subred al cambiar de LAN no administrada
cat >/usr/local/bin/ozxen-pxe-autocfg.sh <<EOF
#!/usr/bin/env bash
IFACE=\$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if(\$i=="dev") print \$(i+1)}' | head -n1)
[ -z "\$IFACE" ] && exit 0
SERVER_IP=\$(ip -4 addr show "\$IFACE" | awk '/inet / {print \$2}' | cut -d/ -f1 | head -n1)
[ -z "\$SERVER_IP" ] && exit 0
SUBNET_IP=\$(echo "\$SERVER_IP" | awk -F. '{printf "%s.%s.%s.0", \$1, \$2, \$3}')
sed -e "s/__IFACE__/\$IFACE/g" -e "s/__SUBNET_IP__/\$SUBNET_IP/g" -e "s/__SERVER_IP__/\$SERVER_IP/g" \
    "$APP_DIR/pxe/dnsmasq.conf.template" > /etc/dnsmasq.d/pxe-proxy.conf
cat >/srv/pxe/tftp/autoexec.ipxe <<IPXE
#!ipxe
dhcp
chain http://\${SERVER_IP}:8080/ipxe/boot.ipxe?mac=\\\${net0/mac}
IPXE
# Actualizar tambien IP del servidor en autounattend.xml si cambio de red
for xml in /srv/pxe/images/*/autounattend.xml; do
    [ -f "\$xml" ] && sed -i -E "s|http://[0-9.]+:8080|http://\${SERVER_IP}:8080|g" "\$xml" || true
done
EOF
chmod +x /usr/local/bin/ozxen-pxe-autocfg.sh
/usr/local/bin/ozxen-pxe-autocfg.sh

mkdir -p /etc/systemd/system/dnsmasq.service.d
cat >/etc/systemd/system/dnsmasq.service.d/ozxen-autocfg.conf <<EOF
[Unit]
Wants=network-online.target
After=network-online.target

[Service]
ExecStartPre=/usr/local/bin/ozxen-pxe-autocfg.sh
EOF

# 1b. Compilar consola Astro si no existe dist/
if [ ! -f "$APP_DIR/frontend/dist/index.html" ]; then
    if ! command -v npm >/dev/null 2>&1; then
        curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
        apt-get install -y nodejs
    fi
    (cd "$APP_DIR/frontend" && npm ci && npm run build)
fi

# 2. Habilitar dnsmasq ProxyDHCP (configurado por ozxen-pxe-autocfg.sh)
systemctl daemon-reload
systemctl enable dnsmasq
systemctl restart dnsmasq

# 3. Configurar entorno Python y servicio systemd del Panel Web
python3 -m venv "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/pip" install --upgrade pip
"$APP_DIR/.venv/bin/pip" install -r "$APP_DIR/requirements.txt"

cat >/etc/systemd/system/pxe-deploy-panel.service <<EOF
[Unit]
Description=PXE Deploy & Burn-in Panel Web
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
Environment=PXE_SERVER_IP=$SERVER_IP
Environment=PXE_SERVER_PORT=8080
ExecStart=$APP_DIR/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8080
Restart=always

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable pxe-deploy-panel
systemctl restart pxe-deploy-panel

# 4. Abrir puertos en UFW si el firewall de Ubuntu esta activo
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
    ufw allow 67/udp
    ufw allow 69/udp
    ufw allow 4011/udp
    ufw allow 8080/tcp
    ufw allow 445/tcp
fi

echo ""
echo "=== LISTO ==="
echo "Panel Web: http://${SERVER_IP}:8080"
echo "ProxyDHCP activo en interfaz $IFACE ($SUBNET_IP)"
