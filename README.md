# BabbleRack for Mac

An unofficial mod for Towers of Babble that finds your best turn and shows it on the board.

**[Download BabbleRack 2.1.1](https://github.com/jackplum64/BabbleScout/releases/download/v2.1.1/BabbleRack-2.1.1.zip)**

## You need

- A Mac with macOS 12 or newer (Apple silicon or Intel)
- Towers of Babble from Steam (made for Patch 4, version 253)
- Python 3.9 or newer, from https://www.python.org/downloads/macos/

## Install

1. Quit the game.
2. Unzip the download.
3. macOS blocks downloaded programs that aren't notarized, and this one isn't. To allow it, open Terminal and run:

       xattr -dr com.apple.quarantine ~/Downloads/BabbleRack-2.1.1

4. Open the folder and double-click **Install-Mod.command**.
5. Start the game from Steam. The plan panel appears on the level selection screen.

If the installer is refused, allow Terminal under **System Settings → Privacy & Security → App Management** and run it again. Run it again after a game update too.

To remove the mod, double-click **Uninstall-Mod.command**.

The included `README.md` lists the keys and explains the panels.

## Before you use Autopilot

It plays the rest of a level after one click and never asks. It spends resources, can delete buildings and carries on even when a wave will be lost. The game sends its clears to the online leaderboards like any other. It is new and has had little use in a real game. F5 stops it.
