#!/bin/sh
# Put the code on disk live with no downtime.
# A bad update stops here, and the server carries on running the old code.
set -eu
cd "$(dirname "$0")"

node --check server.js

log="$HOME/Library/Logs/huddle.log"
seen=$(wc -l < "$log")
launchctl kill SIGHUP "gui/$(id -u)/com.noob.huddle"
result=''
tries=0
while [ -z "$result" ] && [ "$tries" -lt 80 ]; do
  sleep 0.25
  tries=$((tries + 1))
  result=$(tail -n +"$((seen + 1))" "$log" | grep -E 'reload (ok|failed)' | tail -1 || true)
done
echo "huddle: ${result:-no answer after 20s}"
case "$result" in *'reload ok'*) ;; *) exit 1 ;; esac
