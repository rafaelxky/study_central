#!/usr/bin/env sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ROOT_DIR/frontend"
export DEV_AUTO_LOGIN="${DEV_AUTO_LOGIN:-1}"
exec npm start -- "$@"
