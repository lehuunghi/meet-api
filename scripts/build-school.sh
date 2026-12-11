#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
source_dir=$(realpath "${1:?Usage: build-school.sh PATH_TO_MEET_SERVER [OUTPUT_DIR]}")
output=$(realpath -m "${2:-$root/dist}")
commit=$(<"$root/runtime/upstream-commit")
version=$(git -C "$root" rev-parse HEAD)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

git -C "$source_dir" archive "$commit" runtime/apps/api runtime/apps/web | tar -x -C "$work"
api="$work/runtime/apps/api"
web="$work/runtime/apps/web"
python3 "$root/scripts/prepare-runtime.py" "$api"
mkdir -p "$work/release/web" "$output"
(
  cd "$web"
  npm ci
  npm run build
  cp -R dist/. "$work/release/web/"
)
(
  cd "$api"
  gofmt -w cloudflare.go setup.go cloud_recording.go meet_central.go meet_central_test.go
  go test ./...
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath \
    -ldflags "-s -w -X main.buildCommit=$version -X main.buildVersion=meet-api-${version:0:12}" \
    -o "$work/release/meet" .
)
printf '%s\n' "$commit" > "$work/release/upstream-commit"
printf '%s\n' "$version" > "$work/release/release-version"
tar -C "$work/release" -czf "$output/meet-school-linux-amd64.tar.gz" meet web upstream-commit release-version
printf '%s\n' "$output/meet-school-linux-amd64.tar.gz"
