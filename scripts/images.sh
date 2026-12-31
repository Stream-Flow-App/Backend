#!/bin/sh
# Builds the three images. With "push" it also uploads them and the start file.
#   FRONTEND=../Frontend scripts/images.sh [push]
set -eu
cd "$(dirname "$0")/.."
VERSION=1.0.0
FRONTEND=${FRONTEND:-../Frontend}
name() { echo "zackriver/streamflow-$1"; }
for part in api setup; do docker build --target $part -t "$(name $part):$VERSION" -t "$(name $part):latest" .; done
docker build -t "$(name web):$VERSION" -t "$(name web):latest" "$FRONTEND"
[ "${1:-}" = push ] || exit 0
for part in api setup web; do for tag in $VERSION latest; do docker push "$(name $part):$tag"; done; done
for tag in $VERSION latest; do docker compose -f compose.run.yaml publish -y --with-env "zackriver/streamflow:$tag"; done
