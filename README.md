# BabbleRack

Unofficial planning tools for **Towers of Babble** on the Mac. BabbleRack finds strong turns for your letters and board, and shows where to put each word.

**[Download the mod (3.13.1)](https://github.com/jackplum64/BabbleScout/releases/download/v3.13.1/BabbleRack-3.13.1.zip)** · [All releases](https://github.com/jackplum64/BabbleScout/releases) · [Wiki](https://github.com/jackplum64/BabbleScout/wiki) · [Feature list](FEATURES.md)

## Two tools

| | **Mod** | **Web app (legacy)** |
| --- | --- | --- |
| Where advice appears | Inside the game | In your browser |
| How it reads the game | Directly from the running game | Screen sharing, screenshot or photo |
| Can act for you | Build, Play and Autopilot, when you click | No |
| Changes the game install | Yes, and can be uninstalled | No |
| Status | Current | Finished, not actively developed |
| Download | [3.13.1](https://github.com/jackplum64/BabbleScout/releases/download/v3.13.1/BabbleRack-3.13.1.zip) | [2026-12-21](https://github.com/jackplum64/BabbleScout/releases/download/webapp-2026-12-21/BabbleRack-WebApp-2026-12-21.zip) |

## Install the mod

You need macOS 12 or newer, Towers of Babble from Steam (Patch 4, version 253 or 256) and [Python 3.9 or newer](https://www.python.org/downloads/macos/).

1. Quit the game and unzip the download.
2. macOS blocks downloads that aren't notarized, and this one isn't. Allow it in Terminal:

       xattr -dr com.apple.quarantine ~/Downloads/BabbleRack-3.13.1

3. Double-click **Install-Mod.command**.
4. Start the game from Steam. The plan panel appears on the level selection screen.

**Uninstall-Mod.command** removes it. Run the installer again after a game update.

**Before using Autopilot:** it plays the rest of a level and never asks. It spends resources, can delete buildings and carries on when a wave will be lost. The game sends its clears to the online leaderboards. F5 stops it. **Batch runs** (autopilot over several levels) send no scores or clears unless you turn on `Send scores`, and none of your own progress is saved until you restart the game. Don't use them in 2.7.0 to 2.13.0. Batch runs have had little use in the real game. See [Known limits](https://github.com/jackplum64/BabbleScout/wiki/Known-limits).

## Screenshots

**Web app: a planned turn**

![A planned turn in the web app](images/webapp-best-turn.jpg)

**Web app: start screen**

![The web app start screen](images/webapp-home.jpg)

**Mod companion: experiments**

![The companion's experiments view](images/companion-experiments.jpg)

## What's in this repository

- Downloads are on the [Releases page](https://github.com/jackplum64/BabbleScout/releases).
- [webapp/](webapp/) holds the web app's source.
- The mod's source is not published.

## Credits

Word data comes from [Mootzfeldt's Word Finder](https://github.com/Mootzfeldt/TowersOfBabbleWordFinder). This is a fan project, not affiliated with Everybody House Games.
