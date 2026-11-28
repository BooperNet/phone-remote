#!/bin/sh
# Pair (or re-pair, i.e. rotate) the Mac agent with the relay service.
#
# The agent generates a new random token and stores it only in the login
# Keychain; it prints just the token's SHA-256. That hash is written to the
# dev-server file and to the `phone_remote_agent_token_sha256` Podman secret.
# The old token stops working once the service restarts with the new hash.
set -eu
cd "$(dirname "$0")/.."
AGENT="$HOME/Applications/Booper Remote.app/Contents/MacOS/BooperRemote"
[ -x "$AGENT" ] || { echo "Agent not installed; run mac-agent/scripts/bundle.sh" >&2; exit 1; }

umask 077
mkdir -p .dev
hash=$("$AGENT" pair)
printf '%s\n' "$hash" > .dev/agent-token.sha256
printf '%s' "$hash" | podman secret create --replace phone_remote_agent_token_sha256 - >/dev/null
echo "Paired. Updated .dev/agent-token.sha256 and Podman secret phone_remote_agent_token_sha256."
echo "Restart the service (podman compose up -d --force-recreate, or the dev server) and the agent (it picks up the new token on reconnect)."
