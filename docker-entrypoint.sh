#!/bin/sh
set -e

mkdir -p "${DATA_DIR:-/data}/projects"
exec "$@"
