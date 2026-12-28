#!/bin/sh
set -e

DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "${DATA_DIR}/projects"

if [ "$(id -u)" = "0" ]; then
    chown -R cmykgen:cmykgen "${DATA_DIR}" 2>/dev/null || true
    exec setpriv --reuid=cmykgen --regid=cmykgen --init-groups "$@"
fi

exec "$@"
