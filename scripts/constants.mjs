/**
 * The package identifier. Must match the "id" field of module.json and the module folder name.
 * @type {string}
 */
export const MODULE_ID = "situational-awareness";

/**
 * The socket channel reserved for this module by the "socket" manifest field.
 * @type {string}
 */
export const SOCKET_NAME = `module.${MODULE_ID}`;

/**
 * Localization prefix used by every string in lang/en.json.
 * @type {string}
 */
export const I18N = "SITAWARE";

/**
 * The token flag which lets a GM-controlled token share its sightings with the party.
 * @type {string}
 */
export const SHARE_FLAG = "shareSightings";

/**
 * Hooks called on this client when one of the user's sightings changes. Part of the public API.
 * @enum {string}
 */
export const HOOKS = Object.freeze({
  SIGHTING_CREATED: `${MODULE_ID}.sightingCreated`,
  SIGHTING_UPDATED: `${MODULE_ID}.sightingUpdated`,
  SIGHTING_REMOVED: `${MODULE_ID}.sightingRemoved`
});

/**
 * The user query with which a GM reports a sighting to a user.
 * @type {string}
 */
export const REPORT_QUERY = `${MODULE_ID}.reportSighting`;

/**
 * Upper bound for any render texture this module allocates, matching the core visibility texture limit.
 * @type {number}
 */
export const MAX_TEXTURE_SIZE = 4096;
