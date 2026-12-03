#!/usr/bin/env bash
# Sets up a folder for one business: config.json (from the example), auth/ for its WhatsApp link, state/ for its
# bookings, and an env file for its numbers. Run it as the user the bot runs as, so the bot can read the folder:
#   sudo -u bot scripts/new-client.sh <name>   (CLIENTS_DIR changes the parent, default /srv/booking-bot/clients)
set -euo pipefail
name=${1:-}
if [[ ! $name =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
  echo "Usage: $0 <name>   (lower-case letters, digits and dashes, e.g. nspa or city-barber)" >&2
  exit 1
fi
clients=${CLIENTS_DIR:-/srv/booking-bot/clients}
dir=$clients/$name
if [[ -e $dir ]]; then
  echo "$dir already exists: not touching it." >&2
  exit 1
fi
mkdir -p "$dir/auth" "$dir/state"
chmod 700 "$dir" "$dir/auth" "$dir/state"   # the WhatsApp link and customer details are private
cp "$(dirname "$0")/../config.example.json" "$dir/config.json"
cat > "$dir/env" <<'ENV'
# The business's WhatsApp number to link, international format without + (e.g. 27821234567). Required.
WA_NUMBER=
# Where booking notes go; leave empty for the business's own "message yourself" chat.
OWNER_NUMBER=
# Testing: only these numbers get answers. 0 answers nobody, so real customers are never answered by accident.
# Replace 0 with your own number to test; delete this line to go live.
ONLY_FROM=0
ENV
chmod 600 "$dir/env"
cat <<NEXT
Created $dir
Next:
  1. Edit $dir/config.json (business, hours, services) and $dir/env (WA_NUMBER, and your own number in ONLY_FROM).
  2. sudo systemctl enable --now booking-bot@$name
  3. journalctl -u booking-bot@$name -f   (shows the pairing code the first time)
NEXT
