#!/bin/sh
# Hands the secrets in /keys to the program, unless they were given another way.
set -eu
key() { [ ! -r "/keys/$1" ] || cat "/keys/$1"; }
: "${DATABASE_URL:=postgresql://streamflow:$(key postgres)@postgres:5432/streamflow?sslmode=disable}"
: "${MONGO_URI:=mongodb://streamflow:$(key mongo)@mongo:27017/streamflow?authSource=admin}"
: "${ACCESS_SECRET:=$(key access)}"
: "${RESET_SECRET:=$(key reset)}"
export DATABASE_URL MONGO_URI ACCESS_SECRET RESET_SECRET
exec "$@"
