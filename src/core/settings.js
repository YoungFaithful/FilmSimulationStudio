'use strict';
/** Reads the stored settings, whichever version of the app wrote them. */

const FLOW_STEPS = ['cull', 'develop', 'share', 'backup'];
const DEVELOP_PLACES = ['folder', 'original'];
/** Settings of earlier versions that mean nothing any more: the hand-off to X RAW Studio, until 0.2.0. */
const DROPPED = ['editDir'];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @returns {object | null} the four steps as booleans; null when it is no answer to the question which steps to show */
function cleanFlow(flow) {
  if (!isObject(flow) || !FLOW_STEPS.some((step) => typeof flow[step] === 'boolean')) return null;
  return Object.fromEntries(FLOW_STEPS.map((step) => [step, flow[step] !== false]));
}

/** @param {object} stored as saved @param {object} defaults @returns {object} complete settings; `flow` is null until the user was asked */
function readSettings(stored, defaults) {
  const settings = { ...defaults, ...stored };
  for (const name of DROPPED) delete settings[name];
  if (isObject(settings.finishOptions)) {
    settings.finishOptions = { ...settings.finishOptions };
    delete settings.finishOptions.edit;
  } else delete settings.finishOptions;
  settings.flow = cleanFlow(settings.flow);
  if (!DEVELOP_PLACES.includes(settings.developPlace)) settings.developPlace = 'folder';
  return settings;
}

module.exports = { readSettings, cleanFlow, FLOW_STEPS, DEVELOP_PLACES };
