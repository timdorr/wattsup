#!/bin/bash
# Build on the same OS and architecture as the server. Never copy local configuration.
set -euo pipefail
cd "$(dirname "$0")/.."

archive=${1:?Pass the output archive path}
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

pnpm build
cp package.json pnpm-lock.yaml pnpm-workspace.yaml "$stage/"
pnpm --dir "$stage" install --prod --frozen-lockfile

cp -R dist start.server.ts runtime.server.ts model.ts ranges.ts thresholds.ts time.ts "$stage/"
mkdir "$stage/deploy"
cp deploy/{activate.sh,nginx.conf,role.sql,wattsup-web.service,environment.example} "$stage/deploy/"
install -m 755 "$(node -p 'process.execPath')" "$stage/node"

mkdir "$stage/server"
for source in server/*.ts; do
  [[ $source == *.test.ts ]] || cp "$source" "$stage/server/"
done

chmod 755 "$stage"
tar -C "$stage" -czf "$archive" .
