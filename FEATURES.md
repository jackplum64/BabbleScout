# Feature list

"Mod" means BabbleRack 2.8.0. "Web app" means the final legacy release.

## Mod: planning
- Finds turns from the live rack, board, resources, wave, relics, talents and drafts
- Ghost buildings on the board and a numbered plan panel
- No priority to set: the solver decides what matters in each position
- Ticks off steps as you follow a plan, and keeps it while you move, type or fight
- Search deeper: 25 to 100 times as many moves, with progress, time left and the best plan so far
- Weighs moving, swapping or deleting existing buildings, and bonus pads
- Follows the level's word, modifier, letter bag and enemy rules, with tips for rules it doesn't know
- Values open quests and names the quest a step advances
- Forecasts the next wave from the game's rules and protects harvesters on enemy paths
- Advises whether to use the free rack reroll, and at which point in the turn

## Mod: single plays
- Ranks single words by role, with full numbers on hover
- Defense ranked by damage needed to bring a building down
- Support filtered to offensive or defensive auras

## Mod: shop, rewards and levels
- Rack and harvest upgrade values over the waves left, with "save for it" advice
- Letter card scores for now and later, including when to reroll a card
- Relic estimates for 73 of 113 relics, the game's text for the rest
- A tip naming relics you own that the forecast leaves out
- Favorite and Avoid marks for relics, remembered
- Major quest comparison, including which building should get the third modifier slot
- Three suggested levels to unlock, and a recommended starting lineup
- Words to master (from rank 5): up to three of your words, the challenge to play next and a button that opens it

## Mod: lenses (F2)
- Predicted enemy paths from each entrance to the first building reached, red where no tower covers them
- Heatmaps of tower cover, by number of towers or damage per second
- Tower range outlines, and what a held tower would add
- Board now or the selected plan, this wave or the next
- The simulated fight: where enemies take damage and die, which buildings are hit first and how often they fall, and what each tower contributes

## Mod: talents
- Recommends librarian and communal talents before a level, with an Equip button

## Mod: actions
- Build and Play buttons for each step, and Play all
- Move, swap, remove, or Delete + play, with checks before each action
- Stop cancels pending steps
- Autopilot for the rest of a level, with optional deep search (F5 stops it); it says what it is waiting for
- Batch runs: 1 to 100 random levels on autopilot, quick or deep, with your starters or the best allowed on each level. Nothing is scored or saved, and the game menu pauses it (in 2.7.0 to 2.13.0 a batch can lose progress; use [2.13.1](https://github.com/jackplum64/BabbleScout/releases/tag/v2.13.1) or newer)

## Mod: controls
- Keys for shuffle, alphabetize and start wave
- Solver setting: Full, Single plays only, or Off (F4)
- Toggle single plays, all advice, the plan panel and ghosts
- Rebindable keys and draggable windows
- Clicks and scrolling on a window don't reach the map behind it

## Companion app
- Runs: every recorded wave, with forecast against real result
- Compare plans: solve a recorded position again with other settings
- Accuracy, Simulator and Tuning pages: forecasts against real waves, and thousands of simulated games to compare or train versions of the model
- Model: change what the mod uses in the game
- Works locally; recording can be turned off

## Web app: reading the game
- Watch a shared game window, upload or paste a screenshot, or take a photo
- Rack and building-name recognition, with guesses marked for review
- Perspective correction, grid alignment and terrain detection
- Board editor for letters, obstacles, resources, enemy entries, bonus squares and modifiers
- Undo

## Web app: planning
- Best turn with up to three plans and several priorities
- Single plays ranked by role
- Starting inventory for wave 1
- Meta-word and next-turn setups
- Wave forecast with targeting suggestions
- Shop and reroll comparison, letter upgrade advice, relic draft comparison
- Secret class tracking and current board forecast
- Run settings for relics, talents, mastery and discovered word pairs
- Game Director mode (optional)

## Web app: other
- Game overlay on macOS 14+ (Mac Watch)
- Use from a phone on the same network
- Screen reading runs in your browser; no account or API key
