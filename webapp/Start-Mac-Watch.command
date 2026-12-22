#!/bin/bash
# Optional macOS 14+ fallback. The helper and the static server share a lifetime.
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ "$(sw_vers -productVersion | cut -d. -f1)" -lt 14 ] || ! xcrun --find clang >/dev/null 2>&1; then
  echo "Mac Watch requires macOS 14 or newer and Apple's Command Line Tools. Use Start.command for the browser version."
  exit 1
fi
echo "Starting BabbleRack with the Mac window picker…"
python3 -u - <<'PY'
import plistlib
import subprocess
import tempfile
import threading
from pathlib import Path
from server import DEV_ROOT, DevLog, make_server

with tempfile.TemporaryDirectory(prefix="BabbleScout-") as temp:
    contents = Path(temp) / "BabbleRack.app" / "Contents"
    app = contents / "MacOS" / "BabbleScout"
    app.parent.mkdir(parents=True)
    (contents / "Info.plist").write_bytes(plistlib.dumps({
        "CFBundleName": "BabbleRack", "CFBundleExecutable": app.name,
        "CFBundleIdentifier": "local.babblescout.watch", "CFBundlePackageType": "APPL",
        "NSHighResolutionCapable": True,
    }))
    subprocess.run(["xcrun", "clang", "-fobjc-arc", "-mmacosx-version-min=14.0",
                    "-framework", "Cocoa", "-framework", "ScreenCaptureKit", "-framework", "WebKit",
                    "tools/MacWatch.m", "tools/GameOverlay.m", "-o", app], check=True)
    print("Mac Watch built. Choose Watch window in BabbleRack.")
    # Dev logging is on: every session records turns, plans and scans to
    # devlogs/<session>/ for reviewing human and solver play side by side.
    dev = DevLog(DEV_ROOT)
    print("Dev log:", dev.folder, flush=True)
    with make_server("127.0.0.1", 0, dev) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            subprocess.run([app, f"http://127.0.0.1:{server.server_port}/"], check=True)
        except KeyboardInterrupt:
            pass
        finally:
            server.shutdown()
PY
