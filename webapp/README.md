# BabbleRack web app (legacy)

The planner that came before the in-game mod. It runs in your browser on your own Mac and reads the game from a shared window, a screenshot or a photo. It does not change the game.

For play on a Mac, the [mod](https://github.com/jackplum64/BabbleScout/releases/latest) is newer and needs no scanning. The web app is no longer the main focus.

## Run it

1. Unzip, then clear the macOS download block once, in Terminal:

       xattr -dr com.apple.quarantine ~/Downloads/BabbleRack-WebApp

2. Double-click **Start.command** and keep Terminal open. The app opens at http://127.0.0.1:8765/. Stop it with Control-C.

You need Python 3.9 or newer and a recent browser. Without the launcher, run `python3 server.py` in this folder. Opening the HTML file directly does not work.

## Give it your board

- **Watch window** shares the game window from your browser. Allow screen recording for the browser under **System Settings → Privacy & Security → Screen & System Audio Recording**.
- **Upload image** or paste a screenshot, or **Take photo** on a phone.
- **Edit** the rack and use the board editor to correct anything misread. Orange letters are guesses.

The **Link game** button needs an older mod that is not included. It does not connect to the current BabbleRack mod.

## Other ways to run it

- **Start-Mac-Watch.command** (macOS 14+, needs Apple's Command Line Tools) builds a small app that draws plans over the game window. **It records your sessions, including images of the game window, to a `devlogs` folder next to the app.** The files stay on your Mac. Delete the folder whenever you like.
- **Start-WiFi.command** lets a phone on the same network use it. There is no password: anyone on that network can open it, so use it only at home.

## Credits

Word data comes from [Mootzfeldt's Word Finder](https://github.com/Mootzfeldt/TowersOfBabbleWordFinder) (`web/data-license.txt`). Screen reading uses OpenCV.js (`web/opencv-license.txt`). The Pixelify Sans font license is in `web/pixelify-license.txt`.

Unofficial fan project. Towers of Babble belongs to Everybody House Games.
