// "What do you want to do?": which steps the app shows, asked once at the start, and the settings with the same questions.
import type { DevelopPlace, Flow, FlowStep, FolderSetting, Settings } from '../shared/types.js';
import { h, openDialog, type Props } from './dom.js';
import { dragLocationChoice, onlineChoice } from './location-online.js';
import { originalsChoice, setDragOriginals } from './drag-tray.js';
import { changeFolder, shortPath } from './finish.js';
import { cameraFiles } from './camera-files.js';
import { t } from './i18n.js';
import { emit, hasStep, state } from './state.js';
import { showTour } from './tour.js';

const STEPS: FlowStep[] = ['cull', 'develop', 'share', 'backup'];
/** Minutes */
const GAP_CHOICES = [5, 15, 30, 60, 120, 240];
const PLACES: DevelopPlace[] = ['folder', 'original'];
const ALL = Object.fromEntries(STEPS.map((name) => [name, true])) as Flow;
const isMac = () => state.env.platform === 'darwin';

async function save(patch: Partial<Settings>) {
  Object.assign(state.settings, await window.ft.setSettings(patch));
  emit('settings');
}

function choice(props: Props<HTMLInputElement>, title: string, text = '') {
  return h('label.choice', null, h('input', props), h('span', null, h('strong', null, title), text && h('span.dim', null, text)));
}

/** Where developed pictures go: asked right below the step it belongs to. */
const places = (redraw: () => void) => h('div.places', { role: 'radiogroup', aria: t('placeTitle') }, h('p.dim', null, t('placeTitle')), PLACES.map((place) => choice({
  type: 'radio', name: 'place', checked: state.settings.developPlace === place, onchange: () => save({ developPlace: place }).then(redraw),
}, t(`place_${place}`), state.settings.developPlace === place ? t(`place_${place}Text`) : '')));

/** The two questions; `redraw` is called after an answer that changes what is asked. */
const questions = (redraw: () => void, isShort = false) => h('div.choices', null, STEPS.map((name) => [
  choice({ type: 'checkbox', checked: hasStep(name), onchange: (e) => save({ flow: { ...ALL, ...state.settings.flow, [name]: e.target.checked } }).then(redraw) },
    t(`flow_${name}`), name === 'develop' && !isMac() ? t('macOnly') : isShort ? '' : t(`flow_${name}Text`)),
  name === 'develop' && hasStep('develop') && isMac() && places(redraw),
]));

/** Asked once; closing it without an answer shows everything. */
export async function askFlow() {
  const body = h('div.sheet-body');
  const draw = () => body.replaceChildren(questions(draw));
  const dialog: HTMLDialogElement = h('dialog.sheet.setup', null,
    h('header', null, h('h2', null, t('flowTitle')), h('p.dim', null, t('flowLead'))), body,
    h('footer', null, h('button.primary', { onclick: () => dialog.close() }, t('flowGo'))));
  draw();
  const closed = openDialog(dialog);
  dialog.querySelector<HTMLElement>('.primary')!.focus();
  await closed;
  if (!state.settings.flow) await save({ flow: ALL });
}

export async function firstRun() {
  if (!state.settings.flow) await askFlow();
  if (!state.settings.tourDone) await showTour();
}

/** @returns settles when it is closed */
export function openSettings() {
  const body = h('div.sheet-body');
  const folder = (name: FolderSetting) => h('div.destination', null,
    h('span', { title: t(`${name}Hint`) }, t(name)),
    h('span.path', { title: state.settings[name] }, shortPath(state.settings[name])),
    h('button.link', { onclick: async () => { if (await changeFolder(name)) draw(); } }, t('change')));
  const gap = state.settings.groupGapMinutes;
  const gapSelect = h('select', { aria: t('gap'), onchange: (e) => save({ groupGapMinutes: Number(e.target.value) }) },
    [...new Set([...GAP_CHOICES, gap])].sort((a, b) => a - b).map((n) => h('option', { value: n, selected: n === gap }, t('gapMinutes', n))));
  function draw() {
    const top = body.scrollTop;
    body.replaceChildren(...[
      h('h3', null, t('flowTitle')), questions(draw, true),
      h('h3', null, t('grid')), h('label.destination', null, h('span', null, t('gap')), h('span'), gapSelect),
      hasStep('share') && h('h3', null, t('dragTitle')),
      hasStep('share') && dragLocationChoice(draw),
      hasStep('share') && originalsChoice(h('input', { type: 'checkbox', checked: state.settings.dragOriginals, onchange: (e) => setDragOriginals(e.target.checked).then(draw) })),
      ...onlineChoice(draw),
      h('h3', null, t('destinations')), folder('developDir'), folder('backupDir'), folder('uploadDir'), folder('rejectsDir'),
      isMac() && h('h3', null, t('areaCamera')), isMac() && cameraFiles(),
    ].filter(Boolean) as HTMLElement[]);
    body.scrollTop = top;
  }
  const dialog: HTMLDialogElement = h('dialog.sheet.setup', null,
    h('header', null, h('h2', null, t('settingsTitle'))), body,
    h('footer', null, h('button.primary', { onclick: () => dialog.close() }, t('done'))));
  draw();
  const closed = openDialog(dialog);
  dialog.querySelector<HTMLElement>('footer .primary')!.focus();
  return closed;
}
