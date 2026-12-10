#!/bin/bash
# verify.sh — 验证充电上限是否真实生效
echo "=== 1. BCLM firmware limit ==="
/usr/local/bin/smc -k BCLM -r 2>/dev/null | head -1

echo
echo "=== 2. Target value ==="
cat "/Library/Application Support/charge-limit/target" 2>/dev/null || echo "not set"

echo
echo "=== 3. AC-only switch ==="
cat "/Library/Application Support/charge-limit/ac-only" 2>/dev/null || echo "not set"

echo
echo "=== 4. Battery state ==="
pmset -g batt | tail -2

echo
echo "=== 5. Low power mode ==="
pmset -g custom | grep -E "AC Power|Battery Power|lowpowermode"

echo
echo "=== 6. IOKit fields ==="
ioreg -r -c AppleSmartBattery 2>/dev/null | grep -E '"IsCharging"|"ExternalConnected"|"FullyCharged"|"CurrentCapacity"|"MaxCapacity"|"Amperage"|"CycleCount"' | sed 's/^ *//'

echo
echo "=== 7. Daemon state ==="
launchctl print system/com.local.chargelimit 2>/dev/null | grep -E "state|program|last exit|run interval" | head -5 || echo "not loaded"

echo
echo "=== 8. Recent log ==="
tail -5 /Library/Logs/charge-limit.log 2>/dev/null || echo "no log"
