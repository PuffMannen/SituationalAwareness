# Situational Awareness

A Foundry VTT module that marks where hostiles were last seen and which way they went, and keeps nearby allies visible through the fog of war.

![Last known position markers in Foundry VTT: dashed rings with heading arrows and "Just now" labels where tokens left the players' sight](docs/situational-awareness.png)

## Installation

In Foundry, open **Add-on Modules → Install Module** and paste this manifest URL:

```
https://github.com/PuffMannen/SituationalAwareness/releases/latest/download/module.json
```

Enable the module in your world. Both features are on by default. Requires Foundry VTT V14 and works with any game system.

## Last known positions

When a tracked token leaves your sight, a marker stays where you last saw it. An arrow shows which way it was moving, and a label shows how many rounds ago you saw it.

- **Shared:** while any player can see a tracked token, the rest of the party sees a marker that follows it.
- **Shared by the GM:** a token the GM controls, such as a friendly NPC, a charmed hostile or the token of a player who couldn't join, shares what it sees when its **Share Sightings With Party** option is on. Set it in the token's Vision tab, or for every selected token with the Token HUD button. Nothing is shared while the GM also controls a token without the option.
- **Limited to proximity:** with Limit Share Sightings To Proximity on, sightings are shared only within a group of allies standing in proximity of each other, linked in a chain through Proximity Range. Allies who meet exchange their markers, and markers stay when an ally leaves the group.
- **Cleared:** when you see the token again, or see its spot again with the token gone. Clearing every marker on a scene works through the Token controls or a key binding. A GM fog reset or hiding a token also clears them.
- **Saved:** markers survive reloads and scene changes.

By default only hostile tokens are tracked. Neutral tokens and allies you don't own can be tracked too.

### Customizing markers

As GM, click **Customize Markers** in the module settings. Hostiles and allies each have their own tab. Start from a preset (Classic, Modern tactical, Espionage, Science fiction, Arcane fantasy, Horror, Western, Tracker or Minimal), then adjust color, size, shape, outline, heading arrow, image, label and animation. Themed presets give allies their own color. The image can be the token image, a custom image, or any Font Awesome icon drawn in the marker color.

## Proximity awareness

Allies close to one of your tokens stay visible, even around corners or in darkness. They're tinted like explored fog to show you sense them rather than see them. Tokens with a secret disposition are never revealed.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Proximity Awareness | On | Keep nearby allies visible. |
| Proximity Range | 2 grid spaces | How close an ally must be. |
| Proximity Targets | Player-owned and friendly | Which tokens proximity covers. |
| Walls Block Proximity | Off | Walls between tokens cancel proximity. |
| Last Known Positions | On | Leave markers where tracked tokens were last seen. |
| Tracked Tokens | Hostile | Which non-allied tokens leave markers. |
| Track Allies | On | Leave markers for allies you don't own. |
| Sighting Range | 0 (no limit) | Leave no marker for a token last seen farther away than this, in grid spaces. |
| Share Sightings With Party | On | Share markers with the whole party. |
| Limit Share Sightings To Proximity | Off | Share only within a group of allies in proximity. Needs Proximity Awareness. |
| Marker Lifetime | 0 (never) | Remove markers after this many rounds. |
| Clear Empty Markers | On | Fade out a marker when its spot is seen empty. |
| Clear Delay | 2 seconds | How long an empty spot must stay in view first. |
| Show Markers to Game Master | Off | Give the GM markers while controlling tokens. Only the GM sees them. |

Show Markers to Game Master is set per client. All other settings are world settings, changed by the GM.

## Good to know

- Each player's markers come from their own vision, so players who see differently can have different markers.
- Proximity and Sighting Range are measured in a straight line between token centers.
- Sighting Range wins over sight. A token seen beyond the range leaves no marker. Markers already left stay when you walk away.
- If the GM selects tokens where at least one does not **Share Sightings With Party**, sharing is **off**. Foundry merges the vision of all controlled tokens, so tokens without sharing would leak what they see.

## API

Available from the `setup` hook on. Except for `reportSighting`, everything covers only the current user and the scene they are viewing. A `token` can be a Token, a TokenDocument or a token id.

```js
const api = game.modules.get("situational-awareness").api;
api.getSightings();                  // This user's sightings
api.getSighting(token);              // One token's sighting, or null
await api.reportSighting(token, {x, y, users}); // GM only: place a marker for players
api.removeSighting(token);           // Remove one marker, returns whether there was one
api.clearMarkers({notify: false});   // Remove every marker. Notifies unless notify is false
api.isProximityAware(token);         // Whether an ally is in proximity, even if also in plain sight
api.getProximityGroup(token);        // Tokens linked to this one through proximity, itself included
api.getProximityGroup();             // The same for the tokens this user looks through
api.refresh();                       // Re-evaluate all features
```

A sighting is a copy. It holds `tokenId`, `sceneId`, the center `x` and `y`, `direction` in radians or null, `ally`, `reported`, `seenAt` in milliseconds since the epoch, and `age` in rounds, among others.

### Reporting a sighting

As GM, `reportSighting` places a marker for players who never saw the token, such as when a scout or a spell finds it:

```js
await api.reportSighting(token);                            // Where the token stands, to every connected player
await api.reportSighting(token, {x: 1200, y: 800, users}); // Elsewhere, to some users or user ids
```

`x` and `y` are the center of the marker. The report ignores Tracked Tokens, Sighting Range and the sharing settings, and is not passed on to other players. It replaces the marker a player already has. It clears like any other marker. The result is a Map from each user to what happened:

| Result | Meaning |
| --- | --- |
| `placed` | The marker was placed. |
| `stored` | The player is viewing another scene, and gets the marker on opening this one. |
| `visible` | The player already sees the token, so nothing changed. |
| `disabled` | Last Known Positions is off, or the user is a GM without Show Markers to Game Master. |
| `offline` | The user is not connected. |
| `failed` | The user's client did not answer, refused it or could not save it. |

### Hooks

```js
Hooks.on("situational-awareness.sightingCreated", sighting => {});
Hooks.on("situational-awareness.sightingUpdated", sighting => {});
Hooks.on("situational-awareness.sightingRemoved", (sighting, reason) => {});
```

| Reason | The marker was removed because |
| --- | --- |
| `seen` | The user sees the token again. |
| `spotEmpty` | The user saw its spot empty. |
| `expired` | It reached Marker Lifetime. |
| `fogReset` | The GM reset fog of war. |
| `tokenRemoved` | The token was deleted or hidden. |
| `untracked` | The token is no longer tracked, for example after a settings change. |
| `cleared` | The user or a script cleared it. |

- Hooks run on each client whose own markers change, so one event can run them for several players. The GM's client runs them only with Show Markers to Game Master on.
- `sightingUpdated` runs up to four times a second for each teammate who sees a moving token.
- Opening or leaving a scene runs no hooks for its saved markers. Read them with `getSightings()` once the canvas is ready.

To build or contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Support

Questions and ideas go in [Discussions](https://github.com/PuffMannen/SituationalAwareness/discussions). Bugs go in [Issues](https://github.com/PuffMannen/SituationalAwareness/issues); please include your Foundry version and game system.

## License

[MIT](LICENSE). Foundry Virtual Tabletop is covered by its own terms.
