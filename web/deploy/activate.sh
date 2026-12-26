#!/bin/bash
# Run as root from the new or previous release directory.
set -euo pipefail
cd "$(dirname "$0")/.."
release=$(pwd -P)
root=/opt/wattsup-web
[[ $release == "$root"/releases/* && -x node && -f dist/server.mjs ]]

install -m 644 deploy/wattsup-web.service /etc/systemd/system/
ln -sfn "$release" "$root/next"
mv -Tf "$root/next" "$root/current"

systemctl daemon-reload
systemctl enable wattsup-web
systemctl restart wattsup-web
