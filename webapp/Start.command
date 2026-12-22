#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v python3 >/dev/null || ! python3 -c 'import sys; sys.exit(sys.version_info < (3,9))'; then
  echo "Please install Python 3.9 or newer from https://www.python.org/downloads/macos/ and run this file again."
  exit 1
fi
exec python3 server.py "$@"
