import { HOOKS, I18N, MODULE_ID, REPORT_QUERY, SOCKET_NAME } from "../constants.mjs";
import { SETTINGS, getMarkerStyle, getSetting } from "../settings.mjs";
import { getObservers, getRenderedCenter, gridDistance, hasRestrictedVision, isAlly, sharesSightings }
  from "../helpers/observers.mjs";
import { cachePerTask } from "../helpers/cache.mjs";
import { LastKnownMarker } from "../canvas/last-known-marker.mjs";
import { ProximityAwareness } from "./proximity-awareness.mjs";

/** @import { LastKnownData } from "../canvas/last-known-marker.mjs" */
/** @import { MarkerKind, MarkerStyle } from "../data/marker-style.mjs" */
/** @import { TaskCache } from "../helpers/cache.mjs" */

/**
 * The user flag holding persisted sightings, keyed by scene id.
 * @type {string}
 */
const FLAG_KEY = "lastKnown";

/**
 * Minimum movement in pixels before a change of position updates the recorded heading.
 * @type {number}
 */
const HEADING_THRESHOLD = 2;

/**
 * Delay after the canvas is ready before visibility changes are treated as real sightings.
 * Prevents a flood of markers while vision initializes.
 * @type {number}
 */
const ARM_DELAY_MS = 500;

/**
 * How often to check again whether tokens are drawn in place, while they are not, in milliseconds.
 * @type {number}
 */
const SETTLE_RETRY_MS = 100;

/**
 * Shortest time between two shared positions of one token while it stays in view, in milliseconds.
 * @type {number}
 */
const SHARE_INTERVAL_MS = 250;

/**
 * How long shared sightings for other scenes are collected before they are saved, in milliseconds.
 * @type {number}
 */
const STORE_DELAY_MS = 1000;

/**
 * How long a cleared marker takes to fade out, in milliseconds.
 * @type {number}
 */
const FADE_MS = 1000;

/**
 * How long to wait for a user to answer a reported sighting, in milliseconds.
 * @type {number}
 */
const REPORT_TIMEOUT_MS = 10000;

/**
 * What became of a sighting reported to a user: a marker was placed, it was saved for a scene the
 * user is not viewing, the user already sees the token, the user keeps no markers, the user is not
 * connected, or the user's client did not answer, refused it or could not save it.
 * @typedef {"placed"|"stored"|"visible"|"disabled"|"offline"|"failed"} ReportResult
 */

/**
 * Per-marker state used to clear markers whose spot is seen empty.
 * @typedef SpotState
 * @property {boolean} away          Whether the spot has been out of sight since the marker appeared
 * @property {number|null} timer     Pending timeout which starts the fade
 * @property {boolean} fading        Whether the marker is fading out
 */

/**
 * Why a sighting was removed: the token was seen again, its spot was seen empty, it outlived the
 * marker lifetime, the GM reset fog of war, the token was deleted or hidden, the settings or the
 * token no longer allow tracking it, or the user or a script cleared it.
 * @typedef {"seen"|"spotEmpty"|"expired"|"fogReset"|"tokenRemoved"|"untracked"|"cleared"} RemovalReason
 */

/**
 * Last known position tracking. When a tracked token leaves the user's sight, a marker is
 * left where it was last seen, showing the direction it was heading. Markers clear as soon as
 * the token is seen again. Sightings persist per user and can be shared with the party.
 */
export class LastKnownPositions {

  /**
   * Sightings for the current scene, keyed by token id.
   * @type {Map<string, LastKnownData>}
   */
  static #sightings = new Map();

  /**
   * Rendered markers for the current scene, keyed by token id.
   * @type {Map<string, LastKnownMarker>}
   */
  static #markers = new Map();

  /**
   * Per-token visibility state used to detect transitions.
   * The shared center is the position last sent to the party while the token was in view.
   * @type {Map<string, {visible: boolean, center: {x: number, y: number}|null, direction: number|null,
   *   shared?: {x: number, y: number}|null}>}
   */
  static #states = new Map();

  /**
   * Tokens in view whose position was shared recently, keyed by token id. Until the timer ends,
   * further moves only mark the token to be shared again once it does.
   * @type {Map<string, {timer: number, again: boolean}>}
   */
  static #shareTimers = new Map();

  /**
   * Clearing state for each marker, keyed by token id.
   * @type {Map<string, SpotState>}
   */
  static #spots = new Map();

  /**
   * Parent container for markers.
   * @type {PIXI.Container|null}
   */
  static #container = null;

  /**
   * Whether visibility transitions are currently recorded as sightings.
   * @type {boolean}
   */
  static #armed = false;

  /**
   * Whether the current scene's sightings have unsaved changes.
   * @type {boolean}
   */
  static #dirty = false;

  /**
   * Debounced persistence of the current scene's sightings.
   * @type {Function}
   */
  static #persistSoon = foundry.utils.debounce(() => this.#persist(), 1000);

  /**
   * Pending timeout which starts recording sightings after the canvas is ready.
   * @type {number|null}
   */
  static #armTimer = null;

  /**
   * Whether the pending arm timer asks teammates for the tokens they can see.
   * @type {boolean}
   */
  static #askWhenArmed = false;

  /**
   * Ids of the tokens in the user's proximity group when last checked.
   * @type {Set<string>}
   */
  static #group = new Set();

  /**
   * Pending timeout which checks the user's proximity group.
   * @type {number|null}
   */
  static #groupTimer = null;

  /**
   * The user's proximity group as last found, and when.
   * @type {{ids: Set<string>, at: number}|null}
   */
  static #groupCache = null;

  /**
   * Every change to the saved sightings, run one at a time so none overwrites another.
   * @type {Promise<void>}
   */
  static #storeQueue = Promise.resolve();

  /**
   * Sightings for other scenes waiting to be saved, by scene id, then token id. Each stays here
   * until its save is done, so a scene opened meanwhile finds it here or among the saved ones.
   * Teammates share positions several times a second, so they are saved in batches.
   * @type {Map<string, Map<string, LastKnownData>>}
   */
  static #pendingStore = new Map();

  /**
   * Sightings for other scenes whose save failed.
   * @type {WeakSet<LastKnownData>}
   */
  static #unsaved = new WeakSet();

  /**
   * Debounced save of the pending sightings for other scenes.
   * @type {Function}
   */
  static #storeSoon = foundry.utils.debounce(() => this.#storePending(), STORE_DELAY_MS);

  /**
   * Settings which decide which tokens are tracked. Read once per task, because tokens refresh
   * every frame while they move.
   * Proximity is whether sharing is limited to the user's proximity group. Range is the sighting
   * range in grid spaces, 0 for no limit.
   * @type {TaskCache<{enabled: boolean, showForGM: boolean, allies: boolean, dispositions: string,
   *   share: boolean, proximity: boolean, range: number}>}
   */
  static #trackingSettings = cachePerTask(() => ({
    share: getSetting(SETTINGS.LAST_KNOWN_SHARE),
    proximity: getSetting(SETTINGS.PROXIMITY_ENABLED) && getSetting(SETTINGS.LAST_KNOWN_SHARE_PROXIMITY),
    enabled: getSetting(SETTINGS.LAST_KNOWN_ENABLED),
    showForGM: getSetting(SETTINGS.LAST_KNOWN_GM),
    allies: getSetting(SETTINGS.LAST_KNOWN_ALLIES),
    dispositions: getSetting(SETTINGS.LAST_KNOWN_DISPOSITIONS),
    range: getSetting(SETTINGS.LAST_KNOWN_RANGE)
  }));

  /**
   * The marker style for each kind, shared by every marker drawn in one task.
   * @type {TaskCache<Record<MarkerKind, MarkerStyle>>}
   */
  static #styles = cachePerTask(() => ({enemy: getMarkerStyle("enemy"), ally: getMarkerStyle("ally")}));

  /**
   * Whether the GM controls tokens and every one of them shares its sightings and has vision.
   * Core shows the whole scene to a GM controlling only tokens without vision. Read once per task,
   * because the GM's client asks for every token refresh.
   * @type {TaskCache<boolean>}
   */
  static #controlledShare = cachePerTask(() => {
    const controlled = canvas.tokens?.controlled ?? [];
    return (controlled.length > 0) && controlled.every(t => t.hasSight && sharesSightings(t));
  });

  /* -------------------------------------------- */
  /*  Registration                                */
  /* -------------------------------------------- */

  /**
   * Register hooks used by this feature.
   */
  static registerHooks() {
    Hooks.on("canvasReady", () => this.#onCanvasReady());
    Hooks.on("canvasTearDown", () => this.#onCanvasTearDown());
    Hooks.on("refreshToken", token => this.#onRefreshToken(token));
    Hooks.on("deleteToken", document => this.#onDeleteToken(document));
    Hooks.on("deleteScene", scene => this.#forgetStored(scene.id));
    Hooks.on("updateToken", (document, changes) => {
      if ( changes.hidden === true ) this.#onDeleteToken(document);
      if ( game.user.isGM && document.object?.controlled && (changes.flags?.[MODULE_ID] || ("sight" in changes)) ) {
        this.#controlledShare.clear();
        this.#arm();
      }
    });
    Hooks.on("sightRefresh", () => {
      this.#refreshContainerVisibility();
      this.#checkSpots();
    });
    Hooks.on("controlToken", () => {
      this.#controlledShare.clear();
      this.#groupCache = null;
      this.#refreshContainerVisibility();
      // The GM's vision changes with the controlled tokens. What the old ones saw was never seen
      // by the new ones, so tracking starts over once vision settles.
      if ( game.user.isGM && canvas.ready ) this.#arm();
    });
    Hooks.on("updateCombat", () => this.refresh());
    Hooks.on("deleteCombat", () => this.refresh());
    Hooks.on("updateWorldTime", () => this.refresh());
  }

  /* -------------------------------------------- */

  /**
   * Listen for sightings shared by other users, and for fog of war resets. Called once the game
   * is ready.
   */
  static activateSocket() {
    game.socket.on(SOCKET_NAME, message => {
      if ( message?.action === "sighting" ) this.#receiveSighting(message.data, message.from);
      else if ( message?.action === "sync" ) this.#receiveSync(message);
      else if ( message?.action === "request" ) this.#answerRequest(message.sceneId);
    });
    // Core calls no hook when the GM resets fog of war. The server announces each reset to every
    // connected user with this event, whichever scene they are viewing.
    game.socket.on("resetFog", data => this.#onFogReset(data?.sceneId));
  }

  /* -------------------------------------------- */

  /**
   * Accept sightings reported by a GM. The server names the sender of a query, unlike the contents
   * of a message, so a player cannot pose as the GM.
   */
  static registerQuery() {
    CONFIG.queries[REPORT_QUERY] = (sighting, {user}) => {
      if ( !user?.isGM ) throw new Error("Only a GM can report sightings");
      return this.#receiveReport(sighting);
    };
  }

  /* -------------------------------------------- */

  /**
   * Drop saved sightings of scenes and tokens which no longer exist. They were deleted while this
   * user was away, so the hooks which drop them never ran here. Called once the game is ready.
   */
  static pruneStored() {
    const prune = async () => {
      const changes = {};
      for ( const [sceneId, stored] of Object.entries(game.user.getFlag(MODULE_ID, FLAG_KEY) ?? {}) ) {
        const tokens = game.scenes.get(sceneId)?.tokens;
        const list = Array.isArray(stored) ? stored : [];
        const kept = tokens ? list.filter(s => tokens.has(s?.tokenId)) : [];
        if ( kept.length && (kept.length === list.length) ) continue;
        changes[`flags.${MODULE_ID}.${FLAG_KEY}.${sceneId}`] = kept.length ? kept : _del;
      }
      if ( foundry.utils.isEmpty(changes) ) return;
      try {
        await game.user.update(changes);
      }
      catch(err) {
        console.error("Situational Awareness | Failed to drop sightings of deleted scenes and tokens", err);
      }
    };
    this.#enqueue(prune);
  }

  /* -------------------------------------------- */
  /*  Public API                                  */
  /* -------------------------------------------- */

  /**
   * The sightings currently held for the active scene.
   * @returns {(LastKnownData & {age: number})[]}
   */
  static getSightings() {
    return Array.from(this.#sightings.values(), s => this.#export(s));
  }

  /* -------------------------------------------- */

  /**
   * The sighting currently held of one token on the active scene.
   * @param {string} tokenId
   * @returns {(LastKnownData & {age: number})|null}
   */
  static getSighting(tokenId) {
    const sighting = this.#sightings.get(tokenId);
    return sighting ? this.#export(sighting) : null;
  }

  /* -------------------------------------------- */

  /**
   * Remove the marker of one token on the current scene for this user.
   * @param {string} tokenId
   * @returns {boolean}   Whether there was a marker to remove
   */
  static removeSighting(tokenId) {
    if ( !this.#sightings.has(tokenId) ) return false;
    this.#remove(tokenId, "cleared");
    return true;
  }

  /* -------------------------------------------- */

  /**
   * Copy a sighting for use outside this module, dated in real time and with its age in rounds.
   * @param {LastKnownData} sighting
   * @returns {LastKnownData & {age: number}}
   */
  static #export(sighting) {
    return {
      ...foundry.utils.deepClone(sighting),
      seenAt: sighting.seenAt + LastKnownPositions.#launchTime(),
      age: this.#ageInRounds(sighting)
    };
  }

  /* -------------------------------------------- */

  /**
   * Remove every marker on the current scene for this user.
   * @param {object} [options]
   * @param {boolean} [options.notify=true]   Show a notification
   */
  static clear({notify=true}={}) {
    if ( !canvas.ready ) return;
    for ( const tokenId of Array.from(this.#sightings.keys()) ) this.#remove(tokenId, "cleared");
    if ( notify ) ui.notifications.info(game.i18n.localize(`${I18N}.Notifications.MarkersCleared`));
  }

  /* -------------------------------------------- */

  /**
   * Report a sighting of a token to users, as a GM.
   * @param {foundry.documents.TokenDocument} document
   * @param {object} [options]
   * @param {number} [options.x]    Center of the marker, by default where the token stands
   * @param {number} [options.y]
   * @param {Iterable<foundry.documents.User|string>} [options.users]   By default every connected player
   * @returns {Promise<Map<foundry.documents.User, ReportResult>>}
   */
  static async report(document, {x, y, users}={}) {
    if ( !game.user.isGM ) throw new Error("Situational Awareness | Only a GM can report sightings");
    const center = document.getCenterPoint();
    const at = {x: x ?? center.x, y: y ?? center.y};
    if ( !Number.isFinite(at.x) || !Number.isFinite(at.y) ) {
      throw new Error("Situational Awareness | The position of a reported sighting must be numbers");
    }
    const recipients = users ? Array.from(users, u => {
      const user = game.users.get(typeof u === "string" ? u : u?.id);
      if ( !user ) throw new Error(`Situational Awareness | No user to report a sighting to: ${u}`);
      return user;
    }) : game.users.filter(u => u.active && !u.isGM);
    const sighting = this.#sightingData(document, {
      center: at,
      size: document.getSize(),
      ally: isAlly({document, actor: document.actor}),
      reported: true
    });
    const send = async user => {
      if ( user.isSelf ) return this.#receiveReport(sighting);
      if ( !user.active ) return "offline";
      try {
        return await user.query(REPORT_QUERY, sighting, {timeout: REPORT_TIMEOUT_MS});
      }
      catch(err) {
        console.warn(`Situational Awareness | Failed to report a sighting to ${user.name}`, err);
        return user.active ? "failed" : "offline";
      }
    };
    return new Map(await Promise.all(recipients.map(async user => [user, await send(user)])));
  }

  /* -------------------------------------------- */

  /**
   * Describe the rendered markers, for troubleshooting from the browser console.
   * @returns {object}
   */
  static debug() {
    const container = this.#container;
    return {
      armed: this.#armed,
      container: container ? {
        visible: container.visible,
        zIndex: container.zIndex,
        index: canvas.interface.children.indexOf(container),
        tokensLayerZIndex: canvas.tokens?.zIndex
      } : null,
      markers: Array.from(this.#markers.values(), marker => ({
        tokenId: marker.data.tokenId,
        direction: marker.data.direction,
        img: marker.data.img,
        alpha: marker.alpha,
        children: marker.children.map(c => `${c.constructor.name}${c.visible ? "" : " (hidden)"}`)
      }))
    };
  }

  /* -------------------------------------------- */

  /**
   * Prune sightings which expired or whose token is no longer tracked, then redraw markers and
   * labels. Used when settings or time change.
   */
  static refresh() {
    this.#trackingSettings.clear();
    this.#styles.clear();
    if ( !canvas.ready || !this.#container ) return;
    for ( const sighting of Array.from(this.#sightings.values()) ) {
      const token = canvas.tokens.get(sighting.tokenId);
      let kind = token ? this.#kindOf(token) : null;
      // A reported sighting stays whether or not its token is tracked
      if ( token && sighting.reported ) kind ??= isAlly(token) ? "ally" : "enemy";
      if ( !kind ) this.#remove(sighting.tokenId, "untracked");
      else if ( this.#isExpired(sighting) ) this.#remove(sighting.tokenId, "expired");
      else if ( sighting.ally !== (kind === "ally") ) {
        sighting.ally = kind === "ally";
        this.#dirty = true;
        this.#persistSoon();
        Hooks.callAll(HOOKS.SIGHTING_UPDATED, this.#export(sighting));
      }
    }
    for ( const marker of this.#markers.values() ) marker.destroy({children: true});
    this.#markers.clear();
    this.#cancelClearing();
    for ( const sighting of this.#sightings.values() ) this.#drawMarker(sighting);
    this.#refreshContainerVisibility();
    this.#checkSpots();
  }

  /* -------------------------------------------- */

  /**
   * Refresh, then start tracking over. Used when a setting changes which tokens are tracked or
   * shared, since tokens were not followed while untracked and their last state is out of date.
   */
  static resetTracking() {
    this.refresh();
    if ( canvas.ready && this.#container ) this.#arm();
  }

  /* -------------------------------------------- */
  /*  Canvas Lifecycle                            */
  /* -------------------------------------------- */

  /**
   * Build the marker container and restore persisted sightings for the new scene.
   */
  static #onCanvasReady() {
    // Draw above the token layer. Each visible token erases its own footprint from everything
    // beneath the token layer in the interface group, which would cut holes in markers.
    this.#container = new PIXI.Container();
    this.#container.eventMode = "none";
    this.#container.zIndex = (canvas.tokens?.zIndex ?? 200) + 1;
    canvas.interface.addChild(this.#container);

    // Saved sightings, plus shared ones for this scene which are still waiting to be saved
    const stored = this.#readScene(canvas.scene.id);
    const pending = this.#pendingStore.get(canvas.scene.id);
    this.#pendingStore.delete(canvas.scene.id);
    let dropped = false;
    for ( let sighting of [...stored, ...(pending?.values() ?? [])] ) {
      // Sightings received for this scene while on another were never measured against the range
      const unchecked = sighting.unchecked;
      if ( unchecked ) {
        sighting = {...sighting};
        delete sighting.unchecked;
      }
      if ( !canvas.scene.tokens.has(sighting.tokenId) || this.#isExpired(sighting)
        || (unchecked && !this.#inRange(sighting)) ) {
        dropped = true;
        continue;
      }
      if ( unchecked ) dropped = true;
      if ( LastKnownPositions.#replaces(sighting, this.#sightings.get(sighting.tokenId)) ) {
        this.#sightings.set(sighting.tokenId, sighting);
      }
    }
    this.refresh();
    // Save what was gathered, without what was dropped, and with the received sightings checked
    if ( pending?.size || dropped ) {
      this.#dirty = true;
      this.#persistSoon();
    }
    this.#arm({ask: true});
  }

  /* -------------------------------------------- */

  /**
   * Forget what is known about which tokens are in view, then seed it again once vision has
   * settled and start recording transitions.
   * @param {object} [options]
   * @param {boolean} [options.ask=false]   Ask teammates for the tokens they can see right now
   */
  static #arm({ask=false}={}) {
    // Arming again before the timer ends still asks, if the earlier call meant to
    const asking = ask || this.#askWhenArmed;
    this.#disarm();
    this.#askWhenArmed = asking;
    const start = () => {
      this.#armTimer = null;
      if ( !canvas.ready ) {
        this.#askWhenArmed = false;
        return;
      }
      // Until a token is first refreshed, it stands at the top left corner and counts as visible.
      // Rendering pauses in a background tab, so the delay alone does not ensure tokens are in place.
      if ( LastKnownPositions.#refreshPending() ) {
        this.#armTimer = setTimeout(start, SETTLE_RETRY_MS);
        return;
      }
      this.#askWhenArmed = false;
      this.#armed = true;
      for ( const token of canvas.tokens.placeables ) {
        this.#states.set(token.id, {visible: token.visible, center: getRenderedCenter(token), direction: null});
        this.#clearReported(token);
        if ( !token.visible || !this.#trackingKind(token) ) continue;
        if ( this.#sightings.has(token.id) ) this.#remove(token.id, "seen");
        this.#shareSoon(token.id);
      }
      // Restored markers were drawn before tracking started, so their spots are not checked yet
      this.#checkSpots();
      // Everyone in the user's proximity group counts as just met
      this.#checkGroup();
      // Tokens teammates see may not move for a while, so they would not be shared otherwise.
      if ( asking && this.#trackingSettings().share && this.#keepsSightings() ) {
        game.socket.emit(SOCKET_NAME, {action: "request", sceneId: canvas.scene.id});
      }
    };
    this.#armTimer = setTimeout(start, ARM_DELAY_MS);
  }

  /* -------------------------------------------- */

  /**
   * Whether vision or any token still waits to be refreshed, so token positions and visibility
   * are not yet up to date.
   * @returns {boolean}
   */
  static #refreshPending() {
    if ( canvas.perception.renderFlags.size ) return true;
    return canvas.tokens.placeables.some(t => t.renderFlags.size);
  }

  /* -------------------------------------------- */

  /**
   * Stop recording transitions and forget which tokens are in view.
   */
  static #disarm() {
    clearTimeout(this.#armTimer);
    this.#armTimer = null;
    this.#armed = false;
    for ( const {timer} of this.#shareTimers.values() ) clearTimeout(timer);
    this.#shareTimers.clear();
    this.#states.clear();
    clearTimeout(this.#groupTimer);
    this.#groupTimer = null;
    this.#group.clear();
    this.#groupCache = null;
  }

  /* -------------------------------------------- */

  /**
   * Save pending changes and release canvas resources before the scene changes.
   */
  static #onCanvasTearDown() {
    this.#disarm();
    this.#askWhenArmed = false;
    if ( this.#dirty ) this.#persist();
    this.#container?.destroy({children: true});
    this.#container = null;
    this.#markers.clear();
    this.#sightings.clear();
    this.#cancelClearing();
    this.#spots.clear();
  }

  /* -------------------------------------------- */

  /**
   * Hide markers when the user is not looking through restricted token vision.
   */
  static #refreshContainerVisibility() {
    if ( !this.#container ) return;
    const showForGM = getSetting(SETTINGS.LAST_KNOWN_GM);
    this.#container.visible = getSetting(SETTINGS.LAST_KNOWN_ENABLED) && hasRestrictedVision()
      && (!game.user.isGM || showForGM);
  }

  /* -------------------------------------------- */
  /*  Tracking                                    */
  /* -------------------------------------------- */

  /**
   * Detect visibility transitions each time a token refreshes.
   * While a tracked token is in view, its position is shared with the party as it moves.
   * When it leaves view, a sighting is recorded where it was last seen.
   * @param {foundry.canvas.placeables.Token} token
   */
  static #onRefreshToken(token) {
    if ( !this.#armed || token.isPreview ) return;
    if ( this.#trackingSettings().proximity ) this.#checkGroupSoon();
    this.#clearReported(token);
    const kind = this.#trackingKind(token);
    if ( !kind ) return;
    const state = this.#states.get(token.id) ?? {visible: false, center: null, direction: null};
    this.#states.set(token.id, state);

    if ( token.visible ) {
      const center = getRenderedCenter(token);
      if ( state.visible && state.center ) {
        const dx = center.x - state.center.x;
        const dy = center.y - state.center.y;
        if ( Math.hypot(dx, dy) >= HEADING_THRESHOLD ) state.direction = Math.atan2(dy, dx);
      }
      state.center = center;
      state.visible = true;
      if ( this.#sightings.has(token.id) ) this.#remove(token.id, "seen");
      const shared = state.shared;
      if ( !shared || (Math.hypot(center.x - shared.x, center.y - shared.y) >= HEADING_THRESHOLD) ) {
        this.#shareSoon(token.id);
      }
      return;
    }

    if ( !state.visible ) return;
    state.visible = false;
    state.shared = null;
    clearTimeout(this.#shareTimers.get(token.id)?.timer);
    this.#shareTimers.delete(token.id);

    // A token hidden by the GM was removed from play, not lost from sight.
    if ( token.document.hidden || !state.center ) return;
    const sighting = this.#createSighting(token, state, kind);
    if ( this.#keepsSightings() && this.#inRange(sighting) ) this.#upsert(sighting);
    // Teammates measure the range from their own tokens
    this.#share(sighting);
  }

  /* -------------------------------------------- */

  /**
   * Whether the user has found a token, so a reported sighting of it is of no use. A GM who sees the
   * whole scene, not looking through any token, has not found anything.
   * @param {foundry.canvas.placeables.Token} token
   * @returns {boolean}
   */
  static #hasFound(token) {
    return token.visible && (!game.user.isGM || hasRestrictedVision());
  }

  /* -------------------------------------------- */

  /**
   * Remove the reported sighting of a token in view. Its token may not be tracked, so tracking alone
   * would not clear it.
   * @param {foundry.canvas.placeables.Token} token
   */
  static #clearReported(token) {
    if ( this.#sightings.get(token.id)?.reported && this.#hasFound(token) ) this.#remove(token.id, "seen");
  }

  /* -------------------------------------------- */

  /**
   * Whether this user may share sightings with the party right now.
   * The GM can see through any token, so the GM shares only while looking through tokens which
   * share their sightings. Core merges the vision of every controlled token, so all must share.
   * @returns {boolean}
   */
  static #mayShare() {
    if ( !this.#trackingSettings().share ) return false;
    return !game.user.isGM || this.#controlledShare();
  }

  /* -------------------------------------------- */

  /**
   * Whether this user keeps sightings of their own. The GM tracks for sharing alone unless
   * Show for GM is on.
   * @returns {boolean}
   */
  static #keepsSightings() {
    return !game.user.isGM || this.#trackingSettings().showForGM;
  }

  /* -------------------------------------------- */

  /**
   * Send a sighting to every other user, if this user shares sightings. The tokens this user looks
   * through go along, so receivers can tell whether the sender is in their proximity group.
   * @param {LastKnownData} sighting
   */
  static #share(sighting) {
    if ( !this.#mayShare() ) return;
    game.socket.emit(SOCKET_NAME, {action: "sighting", data: sighting, from: this.#observerIds()});
  }

  /* -------------------------------------------- */

  /**
   * The ids of the tokens this user looks through.
   * @returns {string[]}
   */
  static #observerIds() {
    return getObservers().map(t => t.id);
  }

  /* -------------------------------------------- */

  /**
   * Send every marker this user holds on the scene to their proximity group, received ones
   * included, along with the tracked tokens in view. Receivers keep whichever sighting of each
   * token is newest. Reported sightings stay with the users they were reported to. The GM's own markers may come from tokens which do not share, so the GM never
   * sends them.
   * @param {object} [options]
   * @param {boolean} [options.reply=false]   Whether this answers a sync, which is not answered again
   */
  static #sendSync({reply=false}={}) {
    if ( game.user.isGM || !this.#mayShare() || !this.#trackingSettings().proximity ) return;
    // Tracked tokens in view are not among the markers, and may not move to be shared again
    const sightings = new Map(Array.from(this.#sightings).filter(([, s]) => !s.reported));
    for ( const token of canvas.tokens.placeables ) {
      const state = this.#states.get(token.id);
      if ( !token.visible || !state?.visible || !state.center ) continue;
      const kind = this.#trackingKind(token);
      if ( kind ) sightings.set(token.id, this.#createSighting(token, state, kind));
    }
    if ( !sightings.size ) return;
    game.socket.emit(SOCKET_NAME, {
      action: "sync",
      sceneId: canvas.scene.id,
      from: this.#observerIds(),
      sightings: Array.from(sightings.values()),
      reply
    });
  }

  /* -------------------------------------------- */

  /**
   * Check the user's proximity group shortly, at most once per interval while tokens move.
   */
  static #checkGroupSoon() {
    if ( this.#groupTimer !== null ) return;
    this.#groupTimer = setTimeout(() => {
      this.#groupTimer = null;
      this.#checkGroup();
    }, SHARE_INTERVAL_MS);
  }

  /* -------------------------------------------- */

  /**
   * Find who is in the user's proximity group now. When anyone joined, send them this user's
   * markers. Whoever joined does the same, so both sides end up with the newest of each.
   */
  static #checkGroup() {
    if ( !this.#armed || game.user.isGM || !this.#trackingSettings().proximity ) return;
    const group = this.#groupIds();
    const joined = [...group].some(id => !this.#group.has(id));
    this.#group = group;
    if ( joined ) this.#sendSync();
  }

  /* -------------------------------------------- */

  /**
   * Ids of the tokens in the user's proximity group, found again at most once per interval, since
   * teammates share positions several times a second.
   * @returns {Set<string>}
   */
  static #groupIds() {
    const now = Date.now();
    if ( this.#groupCache && ((now - this.#groupCache.at) < SHARE_INTERVAL_MS) ) return this.#groupCache.ids;
    const ids = new Set(Array.from(ProximityAwareness.groupOf(getObservers()), t => t.id));
    this.#groupCache = {ids, at: now};
    return ids;
  }

  /* -------------------------------------------- */

  /**
   * Share the position of a token in view, at most once per interval. The first share goes out at
   * once. Moves during the interval are shared when it ends, from the token's latest position,
   * so a moving token ends on its final position.
   * @param {string} tokenId
   */
  static #shareSoon(tokenId) {
    if ( !this.#mayShare() ) return;
    const recent = this.#shareTimers.get(tokenId);
    if ( recent ) {
      recent.again = true;
      return;
    }
    this.#sharePosition(tokenId);
    const entry = {again: false, timer: null};
    entry.timer = setTimeout(() => {
      this.#shareTimers.delete(tokenId);
      if ( entry.again ) this.#shareSoon(tokenId);
    }, SHARE_INTERVAL_MS);
    this.#shareTimers.set(tokenId, entry);
  }

  /* -------------------------------------------- */

  /**
   * Share where a token in view is right now.
   * @param {string} tokenId
   */
  static #sharePosition(tokenId) {
    const token = canvas.tokens?.get(tokenId);
    const state = this.#states.get(tokenId);
    if ( !this.#armed || !token?.visible || !state?.visible || !state.center ) return;
    const kind = this.#trackingKind(token);
    if ( !kind ) return;
    state.shared = state.center;
    this.#share(this.#createSighting(token, state, kind));
  }

  /* -------------------------------------------- */

  /**
   * Share every tracked token in view, because a teammate on the same scene asked for them.
   * @param {string} sceneId
   */
  static #answerRequest(sceneId) {
    if ( !this.#armed || (sceneId !== canvas.scene?.id) ) return;
    for ( const token of canvas.tokens.placeables ) {
      if ( token.visible && this.#states.get(token.id)?.visible && this.#trackingKind(token) ) this.#shareSoon(token.id);
    }
    // A teammate opening the scene in this user's proximity group gets this user's markers too
    this.#sendSync();
  }

  /* -------------------------------------------- */

  /**
   * Forget every sighting on a scene whose fog of war the GM reset. The party starts exploring that
   * scene over, so what they remember of it goes too. Tokens this user can still see are shared
   * again, so teammates keep markers for what the party sees right now.
   * @param {string} sceneId
   */
  static #onFogReset(sceneId) {
    if ( !sceneId ) return;
    this.#pendingStore.delete(sceneId);
    if ( canvas.ready && (sceneId === canvas.scene?.id) ) {
      for ( const tokenId of Array.from(this.#sightings.keys()) ) this.#remove(tokenId, "fogReset");
      for ( const state of this.#states.values() ) state.shared = null;
      this.#answerRequest(sceneId);
      return;
    }
    this.#forgetStored(sceneId);
  }

  /* -------------------------------------------- */

  /**
   * Remove all knowledge of a token which was deleted or hidden by the GM, since either takes it
   * out of play. A token deleted on another scene leaves nothing behind in the saved sightings.
   * @param {foundry.documents.TokenDocument} document
   */
  static #onDeleteToken(document) {
    const sceneId = document.parent?.id;
    if ( !sceneId ) return;
    if ( sceneId !== canvas.scene?.id ) {
      this.#forgetStored(sceneId, document.id);
      return;
    }
    clearTimeout(this.#shareTimers.get(document.id)?.timer);
    this.#shareTimers.delete(document.id);
    this.#states.delete(document.id);
    if ( this.#sightings.has(document.id) ) this.#remove(document.id, "tokenRemoved");
  }

  /* -------------------------------------------- */

  /**
   * Which kind of marker this token leaves when it disappears from view, if any.
   * Nothing is tracked while the feature is off. The GM tracks only while controlling tokens,
   * since the GM sees everything otherwise, and only to show markers or to share them.
   * @param {foundry.canvas.placeables.Token} token
   * @returns {MarkerKind|null}
   */
  static #trackingKind(token) {
    const {enabled, showForGM} = this.#trackingSettings();
    if ( !enabled ) return null;
    if ( game.user.isGM ) {
      if ( !hasRestrictedVision() || !(showForGM || this.#mayShare()) ) return null;
      // The GM sees hidden tokens in sight, which are out of play for everyone else
      if ( token.document.hidden ) return null;
    }
    return this.#kindOf(token);
  }

  /* -------------------------------------------- */

  /**
   * Which kind of marker this token's sightings use, or null if the user does not track it.
   * Users never track their own tokens. The GM never tracks player-owned tokens, nor the tokens
   * the GM looks through.
   * Allies are player-owned or friendly tokens. Every other token is tracked by disposition.
   * @param {foundry.canvas.placeables.Token} token
   * @returns {MarkerKind|null}
   */
  static #kindOf(token) {
    if ( game.user.isGM ? (token.actor?.hasPlayerOwner || token.controlled) : token.isOwner ) return null;
    const {allies, dispositions} = this.#trackingSettings();
    if ( isAlly(token) ) return allies ? "ally" : null;
    const D = CONST.TOKEN_DISPOSITIONS;
    const disposition = token.document.disposition;
    let tracked;
    switch ( dispositions ) {
      case "hostile": tracked = disposition === D.HOSTILE; break;
      case "hostileNeutral": tracked = (disposition === D.HOSTILE) || (disposition === D.NEUTRAL); break;
      case "all": tracked = true; break;
      default: tracked = false;
    }
    return tracked ? "enemy" : null;
  }

  /* -------------------------------------------- */

  /**
   * Build sighting data from a token's last visible state.
   * @param {foundry.canvas.placeables.Token} token
   * @param {{center: {x: number, y: number}, direction: number|null}} state
   * @param {MarkerKind} kind
   * @returns {LastKnownData}
   */
  static #createSighting(token, state, kind) {
    return this.#sightingData(token.document, {
      center: state.center,
      size: {width: token.w, height: token.h},
      direction: state.direction,
      ally: kind === "ally"
    });
  }

  /* -------------------------------------------- */

  /**
   * Build sighting data for a token, dated now.
   * @param {foundry.documents.TokenDocument} document
   * @param {object} sighting
   * @param {{x: number, y: number}} sighting.center
   * @param {{width: number, height: number}} sighting.size   Token size in pixels
   * @param {number|null} [sighting.direction=null]
   * @param {boolean} sighting.ally
   * @param {boolean} [sighting.reported=false]
   * @returns {LastKnownData}
   */
  static #sightingData(document, {center, size, direction=null, ally, reported=false}) {
    const combat = game.combat?.started ? {id: game.combat.id, round: game.combat.round} : null;
    return {
      tokenId: document.id,
      sceneId: document.parent.id,
      x: center.x,
      y: center.y,
      width: size.width,
      height: size.height,
      direction,
      disposition: document.disposition,
      ally,
      img: document.texture?.src ?? null,
      worldTime: game.time.worldTime,
      combat,
      seenAt: game.time.serverTime,
      reported
    };
  }

  /* -------------------------------------------- */
  /*  Sighting Storage                            */
  /* -------------------------------------------- */

  /**
   * Add or replace a sighting on the current scene.
   * @param {LastKnownData} sighting
   */
  static #upsert(sighting) {
    const hook = this.#sightings.has(sighting.tokenId) ? HOOKS.SIGHTING_UPDATED : HOOKS.SIGHTING_CREATED;
    this.#sightings.set(sighting.tokenId, sighting);
    this.#markers.get(sighting.tokenId)?.destroy({children: true});
    this.#markers.delete(sighting.tokenId);
    this.#forgetSpot(sighting.tokenId);
    this.#drawMarker(sighting);
    this.#dirty = true;
    this.#persistSoon();
    // The next vision refresh may already reveal the spot, so note now whether it is out of sight
    this.#checkSpots();
    Hooks.callAll(hook, this.#export(sighting));
  }

  /* -------------------------------------------- */

  /**
   * Remove a sighting and its marker from the current scene.
   * @param {string} tokenId
   * @param {RemovalReason} reason
   */
  static #remove(tokenId, reason) {
    // A listener may have removed it already, while a caller goes through a list of sightings
    const sighting = this.#sightings.get(tokenId);
    if ( !sighting ) return;
    this.#sightings.delete(tokenId);
    this.#markers.get(tokenId)?.destroy({children: true});
    this.#markers.delete(tokenId);
    this.#forgetSpot(tokenId);
    this.#dirty = true;
    this.#persistSoon();
    Hooks.callAll(HOOKS.SIGHTING_REMOVED, this.#export(sighting), reason);
  }

  /* -------------------------------------------- */

  /**
   * Write the current scene's sightings to the user's flags.
   * Arrays replace wholesale on update, so removed sightings do not linger.
   * @returns {Promise<void>}
   */
  static async #persist() {
    // A debounced call can fire after the scene changed. Only save a live, modified scene.
    const sceneId = canvas.scene?.id;
    if ( !sceneId || !this.#dirty || !this.#container ) return;
    // A scene being deleted is torn down after it left the collection. Its sightings go with it.
    if ( !game.scenes.has(sceneId) ) return;
    this.#dirty = false;
    const sightings = Array.from(this.#sightings.values());
    await this.#enqueue(() => this.#writeScene(sceneId, sightings));
  }

  /* -------------------------------------------- */

  /**
   * Change the saved sightings once every earlier change is done.
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  static #enqueue(task) {
    const result = this.#storeQueue.then(task);
    // A failed change must not hold up the next one
    this.#storeQueue = result.then(() => {}, err => {
      console.error("Situational Awareness | Failed to change saved sightings", err);
    });
    return result;
  }

  /* -------------------------------------------- */

  /**
   * When the world was launched, by this user's clock, in milliseconds since the epoch. The server
   * clock counts from there. Users agree on the server clock, but their own clocks may differ, so
   * sightings are dated on the server clock and turned into real time only to save them.
   * @returns {number}
   */
  static #launchTime() {
    return Date.now() - game.time.serverTime;
  }

  /* -------------------------------------------- */

  /**
   * The saved sightings of one scene, dated on the current server clock. Those from before the world
   * was launched get a negative date, so anything seen since is newer. Versions up to 0.4.2 saved
   * dates counted from an unknown launch, which end up older than any other.
   * @param {string} sceneId
   * @returns {LastKnownData[]}
   */
  static #readScene(sceneId) {
    const stored = game.user.getFlag(MODULE_ID, FLAG_KEY)?.[sceneId] ?? [];
    const launchTime = LastKnownPositions.#launchTime();
    return stored.map(s => ({...s, seenAt: s.seenAt - launchTime}));
  }

  /* -------------------------------------------- */

  /**
   * Store a list of sightings for one scene in the user's flags.
   * @param {string} sceneId
   * @param {LastKnownData[]} sightings
   * @returns {Promise<boolean>}   Whether they were saved
   */
  static async #writeScene(sceneId, sightings) {
    // An empty list is removed, so scenes without sightings leave nothing behind
    const launchTime = LastKnownPositions.#launchTime();
    const value = sightings.length ? sightings.map(s => ({...s, seenAt: s.seenAt + launchTime})) : _del;
    try {
      await game.user.update({[`flags.${MODULE_ID}.${FLAG_KEY}.${sceneId}`]: value});
      return true;
    }
    catch(err) {
      console.error("Situational Awareness | Failed to save sightings", err);
      return false;
    }
  }

  /* -------------------------------------------- */

  /**
   * Drop the saved sightings of a scene which is not being viewed, or the saved sighting of one
   * token on it, once any save already under way has finished.
   * @param {string} sceneId
   * @param {string|null} [tokenId=null]   Only this token's sighting, or the whole scene if null
   */
  static #forgetStored(sceneId, tokenId=null) {
    const pending = this.#pendingStore.get(sceneId);
    if ( tokenId === null ) this.#pendingStore.delete(sceneId);
    else pending?.delete(tokenId);
    const forget = async () => {
      const stored = this.#readScene(sceneId);
      if ( !stored.length ) return;
      if ( tokenId === null ) {
        try {
          await game.user.update({[`flags.${MODULE_ID}.${FLAG_KEY}.${sceneId}`]: _del});
        }
        catch(err) {
          console.error("Situational Awareness | Failed to forget sightings", err);
        }
        return;
      }
      if ( !stored.some(s => s.tokenId === tokenId) ) return;
      await this.#writeScene(sceneId, stored.filter(s => s.tokenId !== tokenId));
    };
    this.#enqueue(forget);
  }

  /* -------------------------------------------- */

  /**
   * Accept a sighting shared by another user.
   * Ignored if the token is visible here, or a newer sighting already exists. While sharing is
   * limited to proximity, only sightings from the user's proximity group count.
   * @param {LastKnownData} sighting
   * @param {string[]} [from]   The tokens the sender looked through
   */
  static #receiveSighting(sighting, from) {
    if ( !this.#trackingSettings().share || !sighting?.tokenId || !this.#keepsSightings() ) return;

    // Sighting on the scene this user is viewing
    if ( canvas.ready && (sighting.sceneId === canvas.scene.id) ) {
      if ( this.#trackingSettings().proximity && !this.#inGroup(from) ) return;
      this.#accept(sighting);
      return;
    }

    // Nobody on another scene is in proximity of this user
    if ( this.#trackingSettings().proximity ) return;

    // Sighting on another scene: collect it and save it with the others shortly
    let pending = this.#pendingStore.get(sighting.sceneId);
    if ( !pending ) this.#pendingStore.set(sighting.sceneId, pending = new Map());
    if ( !LastKnownPositions.#isNewer(sighting, pending.get(sighting.tokenId)) ) return;
    // Only a GM's query may report. The range is checked once the user opens that scene
    const received = {...sighting, reported: false};
    if ( this.#trackingSettings().range ) received.unchecked = true;
    pending.set(sighting.tokenId, received);
    this.#storeSoon();
  }

  /* -------------------------------------------- */

  /**
   * Accept a sighting reported by a GM, whatever the settings say about tracking and sharing.
   * @param {LastKnownData} sighting
   * @returns {Promise<ReportResult>}
   */
  static async #receiveReport(sighting) {
    const {tokenId, sceneId} = sighting;
    if ( !game.scenes.get(sceneId)?.tokens.has(tokenId) ) throw new Error("The reported token does not exist");
    if ( !this.#trackingSettings().enabled || !this.#keepsSightings() ) return "disabled";

    if ( canvas.ready && (sceneId === canvas.scene?.id) ) {
      // Tokens may count as visible until tracking starts, which clears the marker if this one is
      const token = canvas.tokens.get(tokenId);
      if ( this.#armed && token && this.#hasFound(token) ) return "visible";
      this.#upsert(sighting);
      return "placed";
    }

    let pending = this.#pendingStore.get(sceneId);
    if ( !pending ) this.#pendingStore.set(sceneId, pending = new Map());
    pending.set(tokenId, sighting);
    await this.#enqueue(() => this.#storeScene(sceneId));
    return this.#unsaved.has(sighting) ? "failed" : "stored";
  }

  /* -------------------------------------------- */

  /**
   * Accept every marker an ally in the user's proximity group sent on meeting the group.
   * @param {object} message
   * @param {string} message.sceneId
   * @param {string[]} message.from              The tokens the sender looked through
   * @param {LastKnownData[]} message.sightings
   */
  static #receiveSync({sceneId, from, sightings, reply}) {
    if ( !this.#trackingSettings().share || !this.#trackingSettings().proximity || !this.#keepsSightings() ) return;
    if ( !canvas.ready || (sceneId !== canvas.scene.id) || !Array.isArray(sightings) ) return;
    if ( !this.#inGroup(from) ) return;
    for ( const sighting of sightings ) {
      if ( sighting?.tokenId && (sighting.sceneId === sceneId) && !this.#isExpired(sighting) ) this.#accept(sighting);
    }
    // The sender may have seen the meeting before this client did, and dropped its own sync
    if ( !reply ) this.#sendSync({reply: true});
  }

  /* -------------------------------------------- */

  /**
   * Add a shared sighting on the current scene, unless the token is visible here, not tracked,
   * beyond the sighting range, or already seen more recently.
   * @param {LastKnownData} sighting
   */
  static #accept(sighting) {
    const token = canvas.tokens.get(sighting.tokenId);
    const kind = token && !token.visible ? this.#trackingKind(token) : null;
    if ( !kind || !this.#inRange(sighting) ) return;
    if ( LastKnownPositions.#isNewer(sighting, this.#sightings.get(sighting.tokenId)) ) {
      // Only a GM's query may report
      this.#upsert({...sighting, ally: kind === "ally", reported: false});
    }
  }

  /* -------------------------------------------- */

  /**
   * Whether a sighting is within the sighting range of a token this user looks through, measured
   * in a straight line between centers. A user without such tokens has nothing to measure from,
   * so the range does not apply.
   * Measured from where each token stands, not where it is drawn: a scene which just opened has
   * not drawn its tokens in place yet.
   * @param {{x: number, y: number}} sighting
   * @returns {boolean}
   */
  static #inRange(sighting) {
    const range = this.#trackingSettings().range;
    if ( !(range > 0) ) return true;
    const observers = getObservers();
    if ( !observers.length ) return true;
    return observers.some(t => gridDistance(t.document.getCenterPoint(), sighting) <= range);
  }

  /* -------------------------------------------- */

  /**
   * Whether any token a sender looked through is in this user's proximity group.
   * @param {string[]} [from]
   * @returns {boolean}
   */
  static #inGroup(from) {
    if ( !Array.isArray(from) ) return false;
    const group = this.#groupIds();
    return from.some(id => group.has(id));
  }

  /* -------------------------------------------- */

  /**
   * Save the collected sightings for other scenes.
   */
  static #storePending() {
    for ( const sceneId of this.#pendingStore.keys() ) this.#enqueue(() => this.#storeScene(sceneId));
  }

  /* -------------------------------------------- */

  /**
   * Save the sightings collected for one scene along with those already saved for it. Nothing is
   * left to save if the user opened the scene meanwhile. Must run in the queue, so it reads a list
   * which already holds every earlier sighting.
   * @param {string} sceneId
   * @returns {Promise<void>}
   */
  static async #storeScene(sceneId) {
    const pending = this.#pendingStore.get(sceneId);
    if ( !pending?.size ) return;
    const batch = new Map(pending);
    const stored = this.#readScene(sceneId);
    const kept = stored.filter(s => !LastKnownPositions.#replaces(batch.get(s.tokenId), s));
    const added = [...batch.values()].filter(s => !kept.some(k => k.tokenId === s.tokenId));
    const saved = await this.#writeScene(sceneId, kept.concat(added));
    for ( const [tokenId, sighting] of batch ) {
      if ( !saved ) this.#unsaved.add(sighting);
      // Newer ones may have arrived during the save
      if ( pending.get(tokenId) === sighting ) pending.delete(tokenId);
    }
    if ( !pending.size && (this.#pendingStore.get(sceneId) === pending) ) this.#pendingStore.delete(sceneId);
  }

  /* -------------------------------------------- */

  /**
   * Does a sighting which just arrived replace the saved one for the same token? A report always
   * does, even if the GM turned back the world clock since.
   * @param {LastKnownData|undefined} arrived
   * @param {LastKnownData|undefined} saved
   * @returns {boolean}
   */
  static #replaces(arrived, saved) {
    return !!arrived?.reported || LastKnownPositions.#isNewer(arrived, saved);
  }

  /* -------------------------------------------- */

  /**
   * Is a sighting newer than an existing one for the same token? Any sighting beats none.
   * @param {LastKnownData|undefined} sighting
   * @param {LastKnownData|undefined} existing
   * @returns {boolean}
   */
  static #isNewer(sighting, existing) {
    if ( !sighting ) return false;
    if ( !existing ) return true;
    if ( sighting.worldTime !== existing.worldTime ) return sighting.worldTime > existing.worldTime;
    return sighting.seenAt >= existing.seenAt;
  }

  /* -------------------------------------------- */
  /*  Clearing Empty Spots                        */
  /* -------------------------------------------- */

  /**
   * Fade out markers whose spot the user can see again while the token is not there.
   * A spot only counts as seen again after it has been out of sight since the marker appeared,
   * because a token usually vanishes from a spot which is still in view.
   */
  static #checkSpots() {
    if ( !this.#container || !this.#armed ) return;
    if ( !getSetting(SETTINGS.LAST_KNOWN_CLEAR) || !this.#container.visible ) {
      this.#cancelClearing();
      return;
    }
    const delay = getSetting(SETTINGS.LAST_KNOWN_CLEAR_DELAY) * 1000;
    for ( const [tokenId, marker] of this.#markers ) {
      let spot = this.#spots.get(tokenId);
      if ( !spot ) this.#spots.set(tokenId, spot = {away: false, timer: null, fading: false});
      if ( spot.fading ) continue;
      const {x, y, width, height} = marker.data;
      const visible = canvas.visibility.testVisibility({x, y}, {tolerance: Math.min(width, height) / 4});
      if ( !visible ) {
        spot.away = true;
        if ( spot.timer !== null ) clearTimeout(spot.timer);
        spot.timer = null;
      }
      else if ( spot.away && (spot.timer === null) ) {
        spot.timer = setTimeout(() => this.#fadeAndRemove(tokenId, marker), delay);
      }
    }
  }

  /* -------------------------------------------- */

  /**
   * Fade a marker out, then remove its sighting unless something replaced it meanwhile.
   * @param {string} tokenId
   * @param {LastKnownMarker} marker
   * @returns {Promise<void>}
   */
  static async #fadeAndRemove(tokenId, marker) {
    const spot = this.#spots.get(tokenId);
    if ( !spot || (this.#markers.get(tokenId) !== marker) ) return;
    spot.timer = null;
    spot.fading = true;
    try {
      const completed = await marker.fadeOut(FADE_MS);
      if ( completed && (this.#markers.get(tokenId) === marker) ) this.#remove(tokenId, "spotEmpty");
    }
    catch(err) {
      console.error("Situational Awareness | Failed to fade marker", err);
    }
  }

  /* -------------------------------------------- */

  /**
   * Stop pending fades, keeping what is known about which spots were out of sight.
   * A fade already running finishes, unless its marker was destroyed to be redrawn.
   */
  static #cancelClearing() {
    for ( const [tokenId, spot] of this.#spots ) {
      if ( spot.timer !== null ) clearTimeout(spot.timer);
      spot.timer = null;
      const marker = this.#markers.get(tokenId);
      if ( spot.fading && (!marker || marker.destroyed) ) spot.fading = false;
    }
  }

  /* -------------------------------------------- */

  /**
   * Drop the clearing state of one marker.
   * @param {string} tokenId
   */
  static #forgetSpot(tokenId) {
    const spot = this.#spots.get(tokenId);
    if ( spot?.timer != null ) clearTimeout(spot.timer);
    this.#spots.delete(tokenId);
  }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  /**
   * Create and draw the marker for a sighting.
   * @param {LastKnownData} sighting
   */
  static #drawMarker(sighting) {
    if ( !this.#container ) return;
    const marker = this.#container.addChild(new LastKnownMarker(sighting));
    this.#markers.set(sighting.tokenId, marker);
    marker.draw(this.#styles()[sighting.ally ? "ally" : "enemy"])
      .catch(err => console.error("Situational Awareness | Failed to draw marker", err));
    marker.setAge(this.#ageInRounds(sighting));
  }

  /* -------------------------------------------- */

  /**
   * How many rounds ago a sighting happened. Uses the combat round counter when the same
   * combat is still running, otherwise converts elapsed world time into rounds.
   * @param {LastKnownData} sighting
   * @returns {number}
   */
  static #ageInRounds(sighting) {
    const combat = game.combat;
    if ( sighting.combat && combat?.started && (combat.id === sighting.combat.id) ) {
      return Math.max(0, combat.round - sighting.combat.round);
    }
    const roundTime = CONFIG.time?.roundTime || 6;
    return Math.max(0, Math.floor((game.time.worldTime - sighting.worldTime) / roundTime));
  }

  /* -------------------------------------------- */

  /**
   * Has this sighting outlived the configured lifetime?
   * @param {LastKnownData} sighting
   * @returns {boolean}
   */
  static #isExpired(sighting) {
    const lifetime = getSetting(SETTINGS.LAST_KNOWN_LIFETIME);
    return (lifetime > 0) && (this.#ageInRounds(sighting) >= lifetime);
  }
}
