#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IDF_IMAGE="${IDF_IMAGE:-espressif/idf:v5.3.2}"
VERSION="${HOMER_FW_VERSION:-0.1.0}"

mkdir -p "$SCRIPT_DIR/dist"

docker run --rm \
  -v "$SCRIPT_DIR:/project" \
  -w /project \
  "$IDF_IMAGE" \
  bash -lc "
    idf.py set-target esp32s3 &&
    idf.py build &&
    esptool.py --chip esp32s3 merge_bin -o /project/dist/homer-box3-merged.bin \
      --flash_mode dio --flash_freq 80m --flash_size 16MB \
      0x0 build/bootloader/bootloader.bin \
      0x8000 build/partition_table/partition-table.bin \
      0x10000 build/homer_box3.bin \
      \$(python3 -c \"import csv; rows=[r for r in csv.reader(open('build/partition_table/partition-table.csv')) if r and r[0].strip()=='model']; print(rows[0][3].strip() + ' build/srmodels/srmodels.bin') if rows and __import__('os').path.exists('build/srmodels/srmodels.bin') else print('')\")
  "

BIN_SIZE=$(wc -c < "$SCRIPT_DIR/dist/homer-box3-merged.bin" | tr -d ' ')
BUILT_AT=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

cat > "$SCRIPT_DIR/dist/manifest.json" <<EOF
{
  "name": "Homer ESP32-S3-BOX-3 Satellite",
  "version": "${VERSION}",
  "chipFamily": "ESP32-S3",
  "board": "esp32-s3-box-3",
  "builtAt": "${BUILT_AT}",
  "available": true,
  "parts": [
    {
      "path": "homer-box3-merged.bin",
      "offset": 0,
      "size": ${BIN_SIZE}
    }
  ]
}
EOF

echo "Built $SCRIPT_DIR/dist/homer-box3-merged.bin (${BIN_SIZE} bytes)"
