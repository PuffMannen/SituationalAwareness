/**
 * The public module API, available as game.modules.get("situational-awareness").api from setup on.
 * @module
 */

import { LastKnownPositions } from "./features/last-known-positions.mjs";
import { ProximityAwareness } from "./features/proximity-awareness.mjs";
import { getObservers } from "./helpers/observers.mjs";

/** @import { LastKnownData } from "./canvas/last-known-marker.mjs" */
/** @import { ReportResult } from "./features/last-known-positions.mjs" */

/**
 * A token given as its canvas object, its document or its id.
 * @typedef {foundry.canvas.placeables.Token|foundry.documents.TokenDocument|string} TokenLike
 */

/**
 * The canvas object of a token on the current scene.
 * @param {TokenLike} token
 * @returns {foundry.canvas.placeables.Token|null}
 */
function resolveToken(token) {
  if ( !canvas?.ready ) return null;
  return canvas.tokens.get(resolveId(token)) ?? null;
}

/**
 * @param {TokenLike} token
 * @returns {string|undefined}
 */
function resolveId(token) {
  return typeof token === "string" ? token : token?.id;
}

/**
 * The document of a token. An id is looked up on the scene this user is viewing.
 * @param {TokenLike} token
 * @returns {foundry.documents.TokenDocument|null}
 */
function resolveDocument(token) {
  if ( typeof token === "string" ) return canvas?.scene?.tokens.get(token) ?? null;
  const document = token?.document ?? token;
  return document?.parent?.tokens?.get(document.id) ?? null;
}

/* -------------------------------------------- */

export const api = Object.freeze({

  /**
   * The sightings this user holds on the current scene, as copies.
   * @returns {(LastKnownData & {age: number})[]}
   */
  getSightings: () => LastKnownPositions.getSightings(),

  /**
   * The sighting this user holds of one token on the current scene, as a copy.
   * @param {TokenLike} token
   * @returns {(LastKnownData & {age: number})|null}
   */
  getSighting: token => LastKnownPositions.getSighting(resolveId(token)),

  /**
   * Place a marker for players as if they had seen a token, whatever the settings say about which
   * tokens are tracked, how far and with whom sightings are shared. Only a GM can report.
   * @param {TokenLike} token
   * @param {object} [options]
   * @param {number} [options.x]    Center of the marker, by default where the token stands
   * @param {number} [options.y]
   * @param {Iterable<foundry.documents.User|string>} [options.users]   Who receives it, as users or
   *                                user ids. By default every connected player who is not a GM
   * @returns {Promise<Map<foundry.documents.User, ReportResult>>}   What happened for each user
   */
  reportSighting: async (token, options) => {
    const document = resolveDocument(token);
    if ( !document ) throw new Error("Situational Awareness | reportSighting needs a token on a scene");
    return LastKnownPositions.report(document, options);
  },

  /**
   * Remove this user's marker of one token on the current scene.
   * @param {TokenLike} token
   * @returns {boolean}   Whether there was a marker to remove
   */
  removeSighting: token => LastKnownPositions.removeSighting(resolveId(token)),

  /**
   * Remove all of this user's markers on the current scene.
   * @param {object} [options]
   * @param {boolean} [options.notify=true]   Show a notification
   */
  clearMarkers: options => LastKnownPositions.clear(options),

  /**
   * Whether a token is within this user's proximity awareness, even if it is also in plain sight.
   * @param {TokenLike} token
   * @returns {boolean}
   */
  isProximityAware: token => {
    const resolved = resolveToken(token);
    return !!resolved && ProximityAwareness.isAware(resolved);
  },

  /**
   * The allies linked to a token through a chain of proximity, the token included. Without a token,
   * the group of the tokens this user looks through. Empty while Proximity Awareness is off.
   * @param {TokenLike} [token]
   * @returns {foundry.canvas.placeables.Token[]}
   */
  getProximityGroup: token => {
    if ( !canvas?.ready || !ProximityAwareness.enabled ) return [];
    const seeds = token === undefined ? getObservers() : [resolveToken(token)].filter(t => t);
    return Array.from(ProximityAwareness.groupOf(seeds));
  },

  /**
   * Re-evaluate proximity awareness and redraw markers.
   */
  refresh: () => {
    ProximityAwareness.refresh();
    LastKnownPositions.refresh();
  },

  /**
   * Describe the rendered markers, for troubleshooting. Unsupported: may change in any release.
   * @returns {object}
   */
  debugMarkers: () => LastKnownPositions.debug()
});
