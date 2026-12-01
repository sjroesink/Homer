#!/usr/bin/env bash
set -euo pipefail

export PORT="${PORT:-3000}"
export HOST="${HOST:-0.0.0.0}"
export HOMER_DATA_DIR="${HOMER_DATA_DIR:-/data}"
export HOMER_WEB_DIR="${HOMER_WEB_DIR:-/app/packages/web/dist}"
export HOMER_FIRMWARE_DIR="${HOMER_FIRMWARE_DIR:-/app/firmware/dist}"

exec node /app/packages/bridge/dist/index.js
