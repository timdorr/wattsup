#!/bin/bash
# Store a private onboarding copy for the administrator. Only digests are
# readable by the service. Never echo credentials, even during rotation.
set -euo pipefail
umask 077
cd /etc/wattsup-web

action=${1:?Expected issue or revoke}
name=${2:?Expected a client name}
[[ $name =~ ^[a-zA-Z0-9_-]+$ ]]

exec 9>.client-lock
flock 9
install -d -m 700 clients
touch tokens

case "$action" in
  issue)
    if [[ -e clients/$name ]] || grep -q "^${name}[[:space:]]" tokens; then
      echo 'Revoke the existing client first' >&2
      exit 1
    fi
    openssl rand -hex 32 > "clients/$name"
    ;;
  revoke) rm -f "clients/$name" ;;
  *) exit 1 ;;
esac

awk -v name="$name" '"x" $1 != "x" name' tokens > tokens.new
if [[ $action == issue ]]; then
  digest=$(tr -d '\n' < "clients/$name" | sha256sum | cut -d' ' -f1)
  printf '%s %s\n' "$name" "$digest" >> tokens.new
fi

chown root:wattsup-web tokens.new
chmod 640 tokens.new
mv tokens.new tokens
