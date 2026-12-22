#!/bin/bash
cd "$(dirname "$0")" || exit 1
echo "Use only on a trusted private network. Anyone who can reach this port can open the app."
exec /bin/bash Start.command --lan "$@"
