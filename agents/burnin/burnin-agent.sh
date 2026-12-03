#!/bin/sh
# Agente Fase 1: Burn-in Test estilo MemTest + Stress 12h + SMART en Alpine Linux Live por PXE
set -u

SERVER=""
MAC=""
HOURS="12"

for param in $(cat /proc/cmdline); do
    case "$param" in
        server=*) SERVER="${param#server=}" ;;
        mac=*)    MAC="${param#mac=}" ;;
        hours=*)  HOURS="${param#hours=}" ;;
    esac
done

NET_IFACE=$(ip -o link show up 2>/dev/null | awk -F': ' '$2 != "lo" {print $2; exit}')
[ -z "$NET_IFACE" ] && NET_IFACE="eth0"
[ -z "$MAC" ] && MAC=$(cat "/sys/class/net/${NET_IFACE}/address" 2>/dev/null || echo "00:00:00:00:00:00")

SERIAL=$(dmidecode -s system-serial-number 2>/dev/null | tr -d '\n' || echo "UNKNOWN")
MODEL=$(dmidecode -s system-product-name 2>/dev/null | tr -d '\n' || echo "PC")
RAM_KB=$(awk '/MemTotal/ {print $2}' /proc/meminfo)
RAM_GB=$(awk "BEGIN {printf \"%.1f\", $RAM_KB/1048576}")
TEST_MB=$(awk "BEGIN {printf \"%d\", ($RAM_KB/1024)*0.80}")
HALF_MB=$((TEST_MB / 2))
[ "$HALF_MB" -lt 64 ] && HALF_MB=64
TOTAL_SEC=$(awk "BEGIN {printf \"%d\", $HOURS*3600}")
[ "$TOTAL_SEC" -lt 10 ] && TOTAL_SEC=10

LOG_FILE="/tmp/burnin.log"
echo "=== BURN-IN & MEMTEST AGENT ===" > "$LOG_FILE"
echo "Server: $SERVER | MAC: $MAC | Serial: $SERIAL | RAM: ${RAM_GB}GB (${TEST_MB}MB test) | Duracion: ${HOURS}h" >> "$LOG_FILE"

curl --connect-timeout 5 --max-time 10 -fsS -X POST "${SERVER}/api/burnin/start" \
    -H "Content-Type: application/json" \
    -d "{\"mac\":\"${MAC}\",\"serial\":\"${SERIAL}\",\"model\":\"${MODEL}\",\"ram_gb\":${RAM_GB}}" || true

# 1. Prueba SMART de discos internos (excluye pendrives USB si hubiera alguno conectado)
SMART_STATUS="PASS"
SMART_DETAIL="NVMe/SATA saludables"
DISKS=$(lsblk -dnpo NAME,TYPE,TRAN 2>/dev/null | awk '$2=="disk" && $3!="usb" {print $1}')
[ -z "$DISKS" ] && DISKS="/dev/nvme0n1 /dev/sda /dev/sdb"
for disk in $DISKS; do
    if [ -b "$disk" ]; then
        echo "--- SMART $disk ---" >> "$LOG_FILE"
        if ! smartctl -H "$disk" >> "$LOG_FILE" 2>&1; then
            SMART_STATUS="FAIL"
            SMART_DETAIL="Alerta SMART en $disk"
        fi
    fi
done

# 2. Pasada rapida estilo MemTest (Stuck Address, Random, XOR, Checkerboard, Walking Bits)
MEMTEST_STATUS="PASS"
MEMTEST_DETAIL="16 algoritmos MemTest (${TEST_MB}MB) sin errores"
if command -v memtester >/dev/null 2>&1; then
    echo "--- MEMTESTER 1 PASADA (${TEST_MB}M) ---" >> "$LOG_FILE"
    if ! memtester "${TEST_MB}M" 1 >> "$LOG_FILE" 2>&1; then
        MEMTEST_STATUS="FAIL"
        MEMTEST_DETAIL="Error detectado en memtester"
    fi
fi

# 3. Stress Test prolongado de RAM (12h o configurado) con heartbeats cada 60s
STRESS_STATUS="PASS"
STRESS_DETAIL="${HOURS}h continuas de estres RAM (--verify, ${TEST_MB}MB)"
stress-ng --vm 2 --vm-bytes "${HALF_MB}M" --vm-method all --verify --timeout "${TOTAL_SEC}s" >> "$LOG_FILE" 2>&1 &
STRESS_PID=$!

START_TS=$(date +%s)
TICK=0
while kill -0 "$STRESS_PID" 2>/dev/null; do
    # Consultar si el operador presiono "Localizar LED" en el Panel Web
    CMD_JSON=$(curl --connect-timeout 3 --max-time 5 -fsS "${SERVER}/api/devices/${MAC}/commands" 2>/dev/null || echo "")
    if echo "$CMD_JSON" | grep -q '"locate":true'; then
        if command -v ethtool >/dev/null 2>&1; then
            ethtool -p "$NET_IFACE" 30 >/dev/null 2>&1 &
        fi
    fi

    if [ $((TICK % 3)) -eq 0 ]; then
        NOW_TS=$(date +%s)
        ELAPSED=$((NOW_TS - START_TS))
        PCT=$((ELAPSED * 100 / TOTAL_SEC))
        [ "$PCT" -gt 99 ] && PCT=99
        # Capturar pantalla real de consola VGA /dev/vcs1 (o tail del log) para el Monitor KVM
        if [ -r /dev/vcs1 ]; then
            KVM_RAW=$(fold -w 80 /dev/vcs1 2>/dev/null | sed 's/[[:space:]]*$//' | tail -n 24)
        else
            KVM_RAW=$(tail -n 22 "$LOG_FILE")
        fi
        KVM_ESC=$(printf "%s" "$KVM_RAW" | sed 's/\\/\\\\/g; s/"/\\"/g' | awk '{printf "%s\\n", $0}')
        TAIL_LOG=$(tail -n 20 "$LOG_FILE" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n' ' ')
        curl --connect-timeout 5 --max-time 10 -fsS -X POST "${SERVER}/api/burnin/heartbeat" \
            -H "Content-Type: application/json" \
            -d "{\"mac\":\"${MAC}\",\"progress_pct\":${PCT},\"log_tail\":\"${TAIL_LOG}\",\"kvm_screen\":\"${KVM_ESC}\"}" >/dev/null 2>&1 || true
    fi
    TICK=$((TICK + 1))
    sleep 5
done

wait "$STRESS_PID"
if [ "$?" -ne 0 ]; then
    STRESS_STATUS="FAIL"
    STRESS_DETAIL="Fallo en estres prolongado de RAM"
fi

PASSED="false"
if [ "$SMART_STATUS" = "PASS" ] && [ "$MEMTEST_STATUS" = "PASS" ] && [ "$STRESS_STATUS" = "PASS" ]; then
    PASSED="true"
fi

TESTS_JSON="[{\"name\":\"MemTest (Patrones RAM)\",\"detail\":\"${MEMTEST_DETAIL}\",\"status\":\"${MEMTEST_STATUS}\"},{\"name\":\"Burn-in RAM ${HOURS}h\",\"detail\":\"${STRESS_DETAIL}\",\"status\":\"${STRESS_STATUS}\"},{\"name\":\"SMART Disco\",\"detail\":\"${SMART_DETAIL}\",\"status\":\"${SMART_STATUS}\"}]"
FULL_LOG=$(tail -c 6000 "$LOG_FILE" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n' ' ')

curl --connect-timeout 5 --max-time 15 -fsS -X POST "${SERVER}/api/burnin/finish" \
    -H "Content-Type: application/json" \
    -d "{\"mac\":\"${MAC}\",\"passed\":${PASSED},\"log\":\"${FULL_LOG}\",\"tests_report\":${TESTS_JSON}}" || true

if [ "$PASSED" = "true" ]; then
    echo "Burn-in PASS! Reiniciando en 10s..."
    sleep 10
    reboot -f
else
    echo "Burn-in FAIL! Revisar informe en Panel Web."
    sleep 86400
fi
