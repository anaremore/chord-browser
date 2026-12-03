#!/bin/sh
# agy's current release for Linux x64, from Google's own channel, checked against the hash the channel gives, into /agy.
set -e
apt-get update -qq >/dev/null && apt-get install -y -qq curl ca-certificates >/dev/null 2>&1
m=$(curl -fsSL https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json)
echo "$m"
url=$(node -e 'console.log(JSON.parse(process.argv[1]).url)' "$m")
sha=$(node -e 'console.log(JSON.parse(process.argv[1]).sha512)' "$m")
curl -fsSL -o /agy/cli.tgz "$url"
ls -l /agy/cli.tgz
echo "$sha  /agy/cli.tgz" | sha512sum -c -
mkdir -p /agy/x && tar -xzf /agy/cli.tgz -C /agy/x && rm /agy/cli.tgz
ls -l /agy/x
