# Changelog

## Unreleased

### Added

- Modules and macros can follow sightings through three new hooks: `situational-awareness.sightingCreated`, `sightingUpdated` and `sightingRemoved`. Removal gives a reason.
- New API methods: `getSighting`, `removeSighting` and `getProximityGroup`. Sightings include their age in rounds.
- `reportSighting` lets a GM's macro or module place a marker for players, such as when a scout or a spell finds a token. It works whatever the tracking and sharing settings are.
- API methods that take a token accept a Token, a TokenDocument or a token id.
- `clearMarkers({notify: false})` clears markers without a notification.

### Fixed

- The API is available from the `setup` hook on. Modules whose `ready` hook ran first found nothing.
- A marker no longer stays on an empty spot which comes into view right after the marker appeared, such as by opening a door.
- Saved markers no longer block newer shared sightings of the same token after the world is relaunched.

## 0.4.2

### Added

- Sighting Range leaves no marker for a token last seen farther away than this, in grid spaces. Shared sightings are measured from the receiving player's tokens. It is 0, no limit, by default.

### Fixed

- Markers no longer appear in the top left corner of a scene. When a scene opened while Foundry was not drawing, as in a background tab, tracking started before tokens were in place, and every token was shared at the corner, hidden ones included.
- Saved sightings of deleted scenes and tokens are dropped. They were never shown, but stayed in each user's data. Sightings deleted while a user was away are dropped when that user next connects.

## 0.4.1

### Added

- Markers can show any Font Awesome icon, drawn in the marker color. Set Image to Icon in the marker dialog. The Icon field suggests icons as you type and shows a preview.

### Changed

- Themed presets give allies their own color, so allies and hostiles look different when the same preset is applied to both tabs. Espionage and Western hostiles have new colors.
- Settings that do not apply are now disabled. Disabled settings keep their values.

## 0.4.0

### Added

- Share Sightings With Party lets GM-controlled tokens share their sightings with the party, through a new option in the token's Vision tab. A new Token HUD button sets it for all selected tokens. Any token can share, but only while every token the GM controls has the option on. Foundry merges the vision of all controlled tokens, so tokens without sharing would leak what they see.
- Limit Share Sightings To Proximity shares sightings only within a group of allies in proximity of each other. A chain of allies, each in Proximity Range of the next, counts as one group. Allies who meet exchange their markers, keeping the newest of each, and keep them after parting. Walls Block Proximity and Marker Lifetime apply.

### Fixed

- Taking control of another token as GM, or releasing every token, could leave GM markers in places the new token never saw.
- With Show Markers to Game Master off, the GM's client still saved sightings shared for other scenes.

## 0.3.2

### Changed

- Adjusted texts in settings, hints and dialogs.
- Switched wording from Enemies to Hostiles.

## 0.3.1

### Fixed

- Shared sightings now reach the party while a token is still in view. Before, teammates only got a marker once the player who saw the token lost sight of it. Markers follow a moving token a few times a second.
- A player who opens a scene gets markers for tokens their teammates can already see.
- Resetting a scene's fog of war clears every player's markers for that scene, including players viewing another scene. Tokens a player can still see are shared again straight away.
- Hiding a token clears its markers for every player, since a hidden token is out of play.
- Teammates whose computer clocks disagree no longer reject each other's sightings as older.

## 0.3.0

### Added

- Marker presets for different game worlds: Classic, Modern tactical, Espionage, Science fiction, Arcane fantasy, Horror, Western, Tracker and Minimal. Picking one fills in the marker dialog.
- Last known positions for allies. Player-owned and friendly tokens you do not own can leave markers, controlled by the new Track Allies setting.
- The marker dialog has an Enemies tab and an Allies tab, so allies can have their own style. Presets work on both tabs.
- Markers fade out when you see their spot again and the token is gone. The new Clear Empty Markers and Clear Delay settings control this.
- New marker shapes: square, diamond, triangle, hexagon, star, pentagram, target cross and target bullseye. The outline can be dashed, solid or none for any shape, and the shape can be filled.
- A large heading arrow through the marker, as an alternative to the small arrowhead.
- Marker animations: pulsing fade, pulsing size, pulsing glow and rotation.

### Changed

- Foundry VTT V14 is now the minimum version. V13 was never tested.
- Tracked Tokens now applies only to tokens that are not allies. Its "All" option is renamed "All other tokens".
- Reset to Defaults in the marker dialog now fills in the open tab instead of saving at once. Save to keep the change.
- Proximity awareness and marker tracking read their settings once per refresh instead of once per token, which helps on busy scenes.
- Released under the MIT License.

### Fixed

- With Show Markers to GM on, the GM's sightings were shared with players, revealing enemies they never saw. The GM's markers now stay with the GM.
- Saving the marker dialog had no effect, so markers always used the default style.
- The marker dialog could not scroll when it was taller than the screen.
- Narrowing Tracked Tokens or turning off Track Allies left old markers for tokens no longer tracked. Markers are checked again whenever settings change.
- Shared sightings for another scene could overwrite each other when two arrived at once.
- Switching scenes quickly could leave a burst of false markers on the new scene.

### Removed

- Trailing fog, to keep the module focused. Its settings are no longer registered, and saved fog exploration was never changed by it, so nothing needs cleaning up.

## 0.2.0

- The GM can customize last known position markers from a new settings dialog: color, size, opacity, outline, heading arrow, image and label.
- The client setting Show Ghost Image is replaced by the Image option in that dialog.
- Fixed: allies revealed by proximity were hidden by the fog of war in unexplored areas. They are now shown, tinted with the scene's explored fog color.
- Fixed: last known position markers only showed their ring. The heading arrow, label and ghost image now render.
- Fixed: markers could be cut by visible tokens standing on them. Markers now draw above the token layer.

## 0.1.0

- Proximity awareness: allied tokens near your tokens stay visible.
- Last known positions: markers with heading and age for tokens that leave your sight, persisted per user and optionally shared with the party.
- Trailing fog: explored areas fade back into fog beyond a set distance from your tokens.
