import { I18N, MODULE_ID } from "./constants.mjs";
import { completeMarkerStyle, getMarkerStyleField } from "./data/marker-style.mjs";
import { MarkerStyleConfig } from "./apps/marker-style-config.mjs";

/**
 * Setting keys registered by this module.
 * @enum {string}
 */
export const SETTINGS = Object.freeze({
  PROXIMITY_ENABLED: "proximityEnabled",
  PROXIMITY_RANGE: "proximityRange",
  PROXIMITY_TARGETS: "proximityTargets",
  PROXIMITY_WALLS: "proximityWallsBlock",
  LAST_KNOWN_ENABLED: "lastKnownEnabled",
  LAST_KNOWN_DISPOSITIONS: "lastKnownDispositions",
  LAST_KNOWN_ALLIES: "lastKnownAllies",
  LAST_KNOWN_RANGE: "lastKnownRange",
  LAST_KNOWN_SHARE: "lastKnownShare",
  LAST_KNOWN_SHARE_PROXIMITY: "lastKnownShareProximity",
  LAST_KNOWN_LIFETIME: "lastKnownLifetime",
  LAST_KNOWN_CLEAR: "lastKnownClearEmpty",
  LAST_KNOWN_CLEAR_DELAY: "lastKnownClearDelay",
  LAST_KNOWN_GM: "lastKnownShowGM",
  LAST_KNOWN_STYLE: "lastKnownStyle",
  LAST_KNOWN_ALLY_STYLE: "lastKnownAllyStyle"
});

/**
 * Read one of this module's settings.
 * @param {string} key    A value of {@link SETTINGS}
 * @returns {*}
 */
export function getSetting(key) {
  return game.settings.get(MODULE_ID, key);
}

/**
 * The setting holding each kind of marker style.
 * @type {Readonly<Record<import("./data/marker-style.mjs").MarkerKind, string>>}
 */
export const STYLE_SETTINGS = Object.freeze({
  enemy: SETTINGS.LAST_KNOWN_STYLE,
  ally: SETTINGS.LAST_KNOWN_ALLY_STYLE
});

/**
 * The GM-configured style for one kind of marker, with defaults filled in for any missing field.
 * @param {import("./data/marker-style.mjs").MarkerKind} [kind="enemy"]
 * @returns {import("./data/marker-style.mjs").MarkerStyle}
 */
export function getMarkerStyle(kind="enemy") {
  return completeMarkerStyle(getSetting(STYLE_SETTINGS[kind]), kind);
}

/**
 * Settings which apply only while other settings allow them. Each test receives the values
 * currently entered in the settings dialog.
 * @type {Readonly<Record<string, (values: Record<string, *>) => boolean>>}
 */
const SETTING_DEPENDENCIES = Object.freeze({
  [SETTINGS.PROXIMITY_RANGE]: v => v[SETTINGS.PROXIMITY_ENABLED],
  [SETTINGS.PROXIMITY_TARGETS]: v => v[SETTINGS.PROXIMITY_ENABLED],
  [SETTINGS.PROXIMITY_WALLS]: v => v[SETTINGS.PROXIMITY_ENABLED],
  [SETTINGS.LAST_KNOWN_DISPOSITIONS]: v => v[SETTINGS.LAST_KNOWN_ENABLED],
  [SETTINGS.LAST_KNOWN_ALLIES]: v => v[SETTINGS.LAST_KNOWN_ENABLED],
  [SETTINGS.LAST_KNOWN_RANGE]: v => v[SETTINGS.LAST_KNOWN_ENABLED],
  [SETTINGS.LAST_KNOWN_SHARE]: v => v[SETTINGS.LAST_KNOWN_ENABLED],
  [SETTINGS.LAST_KNOWN_SHARE_PROXIMITY]: v => v[SETTINGS.LAST_KNOWN_ENABLED] && v[SETTINGS.LAST_KNOWN_SHARE]
    && v[SETTINGS.PROXIMITY_ENABLED],
  [SETTINGS.LAST_KNOWN_LIFETIME]: v => v[SETTINGS.LAST_KNOWN_ENABLED],
  [SETTINGS.LAST_KNOWN_CLEAR]: v => v[SETTINGS.LAST_KNOWN_ENABLED],
  [SETTINGS.LAST_KNOWN_CLEAR_DELAY]: v => v[SETTINGS.LAST_KNOWN_ENABLED] && v[SETTINGS.LAST_KNOWN_CLEAR],
  [SETTINGS.LAST_KNOWN_GM]: v => v[SETTINGS.LAST_KNOWN_ENABLED]
});

/* -------------------------------------------- */

/**
 * Register all module settings. Called during the init hook.
 * @param {object} callbacks                        Feature callbacks invoked when settings change
 * @param {Function} callbacks.refreshVisibility    Re-evaluate token visibility
 * @param {Function} callbacks.refreshMarkers       Redraw last-known-position markers
 * @param {Function} callbacks.resetTracking        Redraw markers and start tracking over
 */
export function registerSettings({refreshVisibility, refreshMarkers, resetTracking}) {
  const register = (key, data) => game.settings.register(MODULE_ID, key, {
    name: `${I18N}.Settings.${key}.Name`,
    hint: `${I18N}.Settings.${key}.Hint`,
    config: true,
    ...data
  });

  // Proximity awareness. Settings which also shape proximity groups start tracking over.
  const refreshProximity = () => {
    refreshVisibility();
    resetTracking();
  };
  register(SETTINGS.PROXIMITY_ENABLED, {scope: "world", type: Boolean, default: true, onChange: refreshProximity});
  register(SETTINGS.PROXIMITY_RANGE, {
    scope: "world", type: Number, default: 2, range: {min: 1, max: 20, step: 1}, onChange: refreshProximity
  });
  register(SETTINGS.PROXIMITY_TARGETS, {
    scope: "world", type: String, default: "friendly", onChange: refreshVisibility,
    choices: {
      party: `${I18N}.Settings.${SETTINGS.PROXIMITY_TARGETS}.Party`,
      friendly: `${I18N}.Settings.${SETTINGS.PROXIMITY_TARGETS}.Friendly`,
      all: `${I18N}.Settings.${SETTINGS.PROXIMITY_TARGETS}.All`
    }
  });
  register(SETTINGS.PROXIMITY_WALLS, {scope: "world", type: Boolean, default: false, onChange: refreshProximity});

  // Last known positions
  // Settings deciding which tokens are tracked or shared start tracking over when changed
  register(SETTINGS.LAST_KNOWN_ENABLED, {scope: "world", type: Boolean, default: true, onChange: resetTracking});
  register(SETTINGS.LAST_KNOWN_DISPOSITIONS, {
    scope: "world", type: String, default: "hostile", onChange: resetTracking,
    choices: {
      hostile: `${I18N}.Settings.${SETTINGS.LAST_KNOWN_DISPOSITIONS}.Hostile`,
      hostileNeutral: `${I18N}.Settings.${SETTINGS.LAST_KNOWN_DISPOSITIONS}.HostileNeutral`,
      all: `${I18N}.Settings.${SETTINGS.LAST_KNOWN_DISPOSITIONS}.All`
    }
  });
  register(SETTINGS.LAST_KNOWN_ALLIES, {scope: "world", type: Boolean, default: true, onChange: resetTracking});
  // Applies to sightings recorded from now on. Markers already left stay.
  register(SETTINGS.LAST_KNOWN_RANGE, {scope: "world", type: Number, default: 0, range: {min: 0, max: 100, step: 1}});
  register(SETTINGS.LAST_KNOWN_SHARE, {scope: "world", type: Boolean, default: true, onChange: resetTracking});
  register(SETTINGS.LAST_KNOWN_SHARE_PROXIMITY, {scope: "world", type: Boolean, default: false, onChange: resetTracking});
  register(SETTINGS.LAST_KNOWN_LIFETIME, {
    scope: "world", type: Number, default: 0, range: {min: 0, max: 100, step: 1}, onChange: refreshMarkers
  });
  register(SETTINGS.LAST_KNOWN_CLEAR, {scope: "world", type: Boolean, default: true, onChange: refreshMarkers});
  register(SETTINGS.LAST_KNOWN_CLEAR_DELAY, {
    scope: "world", type: Number, default: 2, range: {min: 0, max: 30, step: 1}, onChange: refreshMarkers
  });
  register(SETTINGS.LAST_KNOWN_GM, {scope: "client", type: Boolean, default: false, onChange: resetTracking});

  // Marker appearance, edited by the GM through its own form rather than the settings list
  for ( const [kind, key] of Object.entries(STYLE_SETTINGS) ) {
    const styleField = getMarkerStyleField(kind);
    game.settings.register(MODULE_ID, key, {
      scope: "world",
      config: false,
      type: styleField,
      default: styleField.getInitialValue({}),
      onChange: refreshMarkers
    });
  }
  game.settings.registerMenu(MODULE_ID, `${SETTINGS.LAST_KNOWN_STYLE}Menu`, {
    name: `${I18N}.Settings.${SETTINGS.LAST_KNOWN_STYLE}.Name`,
    label: `${I18N}.Settings.${SETTINGS.LAST_KNOWN_STYLE}.Label`,
    hint: `${I18N}.Settings.${SETTINGS.LAST_KNOWN_STYLE}.Hint`,
    icon: "fa-solid fa-location-crosshairs",
    type: MarkerStyleConfig,
    restricted: true
  });

}

/* -------------------------------------------- */

/**
 * Disable settings in the core settings dialog while they do not apply, as core's own config
 * dialogs do. Core saves only enabled inputs, so a disabled setting keeps its stored value.
 * @param {foundry.applications.settings.SettingsConfig} app
 * @param {HTMLElement} element
 */
export function disableInapplicableSettings(app, element) {
  const inputOf = key => element.querySelector(`[name="${MODULE_ID}.${key}"]`);
  const update = () => {
    const values = {};
    for ( const key of Object.values(SETTINGS) ) {
      const input = inputOf(key);
      // Players see only client settings, so world settings come from their stored values
      if ( !input ) values[key] = getSetting(key);
      else values[key] = input.type === "checkbox" ? input.checked : input.value;
    }
    for ( const [key, applies] of Object.entries(SETTING_DEPENDENCIES) ) {
      const input = inputOf(key);
      if ( input ) input.disabled = !applies(values);
    }
  };
  for ( const key of Object.values(SETTINGS) ) inputOf(key)?.addEventListener("change", update);
  update();
}
