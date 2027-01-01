/** Reads the stored settings, whichever version of the app wrote them. */

import type { DevelopPlace, Flow, FlowStep, Hint, LabGroup, PlanOptions, Settings } from '../shared/types.js';

const FLOW_STEPS: FlowStep[] = ['cull', 'develop', 'share', 'backup'];
const DEVELOP_PLACES: DevelopPlace[] = ['folder', 'original'];
const LAB_GROUPS: LabGroup[] = ['gFilm', 'gLight', 'gColour', 'gDetail', 'gOutput'];
const HINTS: Hint[] = ['select', 'marks', 'batch'];
/** Whether it is a list of nothing but these names. */
const isListOf = (names: readonly string[], value: unknown) => Array.isArray(value) && value.every((name) => names.includes(name));
/** Settings of earlier versions that mean nothing any more: the hand-off to X RAW Studio, until 0.2.0. */
const DROPPED = ['editDir'] as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The four steps as booleans; null when it is no answer to the question which steps to show */
function cleanFlow(flow: unknown): Flow | null {
  if (!isObject(flow) || !FLOW_STEPS.some((step) => typeof flow[step] === 'boolean')) return null;
  return Object.fromEntries(FLOW_STEPS.map((step) => [step, flow[step] !== false])) as Flow;
}

/** What an earlier version, or a damaged file, may hold on top of the settings of today. */
type StoredSettings = Partial<Settings> & { editDir?: string; finishOptions?: PlanOptions & { edit?: boolean } };

/** The others get their value in readSettings(). */
export type SettingsDefaults = Omit<Settings, 'flow' | 'developPlace' | 'dragOriginals'>;

/** @param stored as saved @returns complete settings; `flow` is null until the user was asked */
function readSettings(stored: StoredSettings, defaults: SettingsDefaults): Settings {
  const settings = { ...defaults, ...stored } as Settings & StoredSettings;
  for (const name of DROPPED) delete settings[name];
  if (isObject(settings.finishOptions)) {
    settings.finishOptions = { ...settings.finishOptions };
    delete settings.finishOptions.edit;
  } else delete settings.finishOptions;
  settings.flow = cleanFlow(settings.flow);
  settings.dragOriginals = settings.dragOriginals === true; // nothing but a clear yes hands out the originals
  settings.dragWithoutLocation = settings.dragWithoutLocation === true && !settings.dragOriginals; // the originals have it
  if (typeof settings.openStreetMap !== 'boolean') delete settings.openStreetMap; // not asked yet: nothing is sent
  if (settings.placeNames !== true || !settings.openStreetMap) delete settings.placeNames; // a yes of its own
  if (!DEVELOP_PLACES.includes(settings.developPlace)) settings.developPlace = 'folder';
  if (!isListOf(LAB_GROUPS, settings.labGroups)) delete settings.labGroups;
  if (typeof settings.labStrip !== 'boolean') delete settings.labStrip;
  if (!isListOf(HINTS, settings.seenHints)) delete settings.seenHints;
  return settings;
}

export { readSettings, cleanFlow, isListOf, FLOW_STEPS, DEVELOP_PLACES, LAB_GROUPS, HINTS };
