// -----------------------------------------------------------------------------
// Known TVs -> Gladys devices and states (pure). One Gladys device per TV.
//
// The categories and types are the ones of the Gladys core: `television/
// volume` (a slider), `television/channel` (a number), `television/channel-
// up` and `channel-down` (push buttons), `text/select` for the input,
// `button/push` for "Power on", "Power off", "Mute" and "Unmute", and the
// power and mute states read only (`unknown/binary`): no switch, nothing an
// "everything on / off" (voice assistants, scenes) could turn into a power
// on. No unit: the core lists none for these categories.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
} from '@gladysassistant/integration-sdk';
import { addressKey, platformId } from './config.js';
import { CHANNEL, DEVICE_TYPE, FEATURES, MAX_INPUTS, TV_INPUT, VOLUME } from './constants.js';

const button = (name, category = C.BUTTON, type = T.BUTTON.PUSH) => ({
  name,
  category,
  type,
  min: 0,
  max: 1,
});

/** The feature definitions, by frozen key, in their frozen order. */
export const FEATURE_SPECS = Object.freeze({
  [FEATURES.POWER]: {
    name: 'Power',
    category: C.UNKNOWN,
    type: T.SENSOR.BINARY,
    min: 0,
    max: 1,
    read_only: true,
    keep_history: true,
  },
  [FEATURES.POWER_ON]: button('Power on'),
  [FEATURES.POWER_OFF]: button('Power off'),
  [FEATURES.VOLUME]: {
    name: 'Volume',
    category: C.TELEVISION,
    type: T.TELEVISION.VOLUME,
    min: VOLUME.min,
    max: VOLUME.max,
    has_feedback: true,
  },
  [FEATURES.MUTED]: {
    name: 'Muted',
    category: C.UNKNOWN,
    type: T.SENSOR.BINARY,
    min: 0,
    max: 1,
    read_only: true,
  },
  [FEATURES.MUTE]: button('Mute'),
  [FEATURES.UNMUTE]: button('Unmute'),
  [FEATURES.SOURCE]: {
    name: 'Input',
    category: C.TEXT,
    type: T.TEXT.SELECT,
    min: 0,
    max: 0,
    has_feedback: true,
  },
  [FEATURES.CHANNEL]: {
    name: 'Channel',
    category: C.TELEVISION,
    type: T.TELEVISION.CHANNEL,
    min: CHANNEL.min,
    max: CHANNEL.max,
  },
  [FEATURES.CHANNEL_UP]: button('Channel up', C.TELEVISION, T.TELEVISION.CHANNEL_UP),
  [FEATURES.CHANNEL_DOWN]: button('Channel down', C.TELEVISION, T.TELEVISION.CHANNEL_DOWN),
});

/** The options of the "Input" dropdown: the tuner, then the AV inputs 1..9 (IAVD). */
export const INPUT_OPTIONS = Object.freeze([
  Object.freeze({ value: TV_INPUT, label: 'TV' }),
  ...Array.from({ length: MAX_INPUTS }, (_, i) =>
    Object.freeze({ value: String(i + 1), label: `Input ${i + 1}` }),
  ),
]);

export function deviceName(device) {
  return `Sharp AQUOS ${device.model ?? ''} (${addressKey(device)})`.replace('  ', ' ');
}

export const idsOf = (gladys, device) => gladys.externalIds(DEVICE_TYPE, platformId(device));

export function buildDevice(gladys, device) {
  const ids = idsOf(gladys, device);
  return {
    name: deviceName(device),
    external_id: ids.device,
    should_poll: false,
    params: [{ name: 'IP_ADDRESS', value: device.host }],
    // Always the full, fixed list: a device published again never loses a feature.
    features: Object.entries(FEATURE_SPECS).map(([key, { name, ...spec }]) => ({
      name,
      external_id: ids.feature(key),
      read_only: false,
      has_feedback: false,
      keep_history: false,
      ...spec,
      ...(key === FEATURES.SOURCE
        ? { supported_options: INPUT_OPTIONS.map((o) => ({ ...o })) }
        : {}),
    })),
  };
}

/** The feature key of a feature external id of a device, or undefined. */
export function featureKey(deviceExternalId, featureExternalId) {
  const prefix = `${deviceExternalId}:`;
  return String(featureExternalId ?? '').startsWith(prefix)
    ? String(featureExternalId).slice(prefix.length)
    : undefined;
}

/**
 * The states of a TV. `state` is the state of a connected TV, `null` for a
 * TV that does not answer (power 0 only), undefined for "nothing known"
 * (nothing published). A field unknown is not published.
 */
export function stateList(gladys, device, state) {
  if (state === undefined) {
    return [];
  }
  const ids = idsOf(gladys, device);
  const id = (key) => ids.feature(key);
  if (state === null) {
    return [{ device_feature_external_id: id(FEATURES.POWER), state: 0 }];
  }
  const states = [];
  if (typeof state.power === 'boolean') {
    states.push({ device_feature_external_id: id(FEATURES.POWER), state: state.power ? 1 : 0 });
  }
  if (Number.isInteger(state.volume)) {
    states.push({ device_feature_external_id: id(FEATURES.VOLUME), state: state.volume });
  }
  if (typeof state.mute === 'boolean') {
    states.push({ device_feature_external_id: id(FEATURES.MUTED), state: state.mute ? 1 : 0 });
  }
  if (Number.isInteger(state.input) && state.input >= 1 && state.input <= MAX_INPUTS) {
    states.push({ device_feature_external_id: id(FEATURES.SOURCE), text: String(state.input) });
  }
  return states;
}
