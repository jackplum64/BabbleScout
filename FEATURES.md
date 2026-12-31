# Feature list

"Mod" means BabbleRack 3.14.1. "Web app" means the final legacy release.

## Mod: planning
- Finds turns from the live rack, board, resources, wave, relics, talents and drafts
- Ghost buildings on the board and a numbered plan panel
- No priority to set: the solver decides what matters in each position
- Ticks off steps as you follow a plan, and keeps it while you move, type or fight
- Deep search by default: after the quick plan it checks up to about five million moves, or as many as it likes with **deepest**, with progress, time left and the best plan so far. It stops when you act, and a button switches back to quick
- Mastery challenges: in a level started for one, plans work toward its major quest or score, including words that are only made and not placed
- Plays the way that won the most simulated levels, with nothing to switch on: wood counts for more in waves 1 to 3, harvesting counts for far more in the first waves, and plans count on towers aiming at bosses, minibosses and elites first
- The best three plans fight a practice battle in the simulator, and the one that does best is recommended. Every plan on screen shows its result
- Whether your board holds the coming wave, as it stands and with the selected plan, from four test fights each
- Names the towers that aren't on Strongest, frames them on the map and sets them with one click
- Weighs moving, swapping or deleting existing buildings, and bonus pads
- Follows the level's word, modifier, letter bag and enemy rules, with tips for rules it doesn't know
- Values open quests and names the quest a step advances
- Forecasts the next wave from the game's rules and protects harvesters on enemy paths
- Advises whether to use the free rack reroll, and at which point in the turn

## Mod: single plays
- Ranks single words by role, with full numbers on hover
- Defense ranked by damage needed to bring a building down
- Support filtered to offensive or defensive auras, or to one aura
- Mods filtered to one effect, ranked by how much a building gains

## Mod: shop, rewards and levels
- Rack and harvest upgrade values over the waves left, with "save for it" advice
- Letter card scores for now and later, including when to reroll a card
- Relic estimates for 73 of 113 relics, the game's text for the rest
- Relic drafts tried out in practice battles on the live board
- A tip naming relics you own that the forecast leaves out
- Favorite and Avoid marks for relics, remembered
- Major quest comparison, including which building should get the third modifier slot
- Three suggested levels to unlock, and a recommended starting lineup
- Words to master (from rank 5): up to three of your words, the challenge to play next, the name of its major quest and a button that opens it

## Mod: lenses (F2)
- Predicted enemy paths from each entrance to the first building reached, red where no tower covers them
- Heatmaps of tower cover, by number of towers or damage per second
- Tower range outlines, and what a held tower would add
- Board now or the selected plan, this wave or the next
- The simulated fight: where enemies take damage and die, which buildings are hit first and how often they fall, and what each tower contributes and fires at
- Over time: the predicted wave with a slider
- Auras: how far they reach and who gains from them
- Last wave: what really happened, next to the prediction

## Mod: talents
- Recommends librarian and communal talents before a level, with an Equip button. The advice comes from 1,500 simulated Abyssal levels for each talent

## Mod: actions
- Build and Play buttons for each step, and Play all
- Move, swap, remove, or Delete + play, with checks before each action
- Stop cancels pending steps
- Autopilot for the rest of a level, with quick, deep or deepest search (F5 stops it), and on into endless mode after a win if you want; it says what it is waiting for
- Targeting: the autopilot sets every tower to Strongest (bosses, minibosses and elites first), and Play sets the towers it places
- Stops before a wave that would probably kill a helpless civilian, and when a wave goes on for ten minutes
- Batch runs: 1 to 100 random levels on autopilot, quick or deep, with your starters or the best allowed on each level. Nothing is scored or saved unless you turn on `Send scores`, and the game menu pauses it
- Discovers new words for the rank that asks for them, in easy levels one after the other. Progress is saved
- Asks for a second click before a batch on a game version that hasn't been checked
- Up to six batches from one click, and optionally quitting the game when they are done
- For tests: play each level twice to compare targeting, starters, search depth, early wood, early income or practice battles, or draw Nearest or Strongest by chance for each wave
- For tests: batches that play your word mastery challenges, by major quest or by score
- Says when the game is set to drop to 30 frames a second in the background, and counts the waves of a batch that ran slow

## Mod: controls
- Keys for shuffle, alphabetize and start wave
- Solver setting: Full, Single plays only, or Off (F4)
- Toggle single plays, all advice, the plan panel and ghosts
- Panels stop at the edge of the screen and scroll
- Rebindable keys and draggable windows
- Clicks and scrolling on a window don't reach the map behind it
- Main menu art: BabbleRack's own pictures and version on the game's main menu (off by default)

## Companion app
- Runs: every recorded wave, with forecast against real result, including what each tower did, what was earned and spent, and how close your buildings came to falling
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
