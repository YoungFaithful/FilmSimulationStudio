// "What do you want to do?": which steps the app shows, asked once at the start, and the settings with the same questions.
import type { DevelopPlace, Flow, FlowStep, FolderSetting, Settings } from '../shared/types.js';
import { h, icon, openDialog, type IconName, type Props } from './dom.js';
import { dragLocationChoice, onlineChoice } from './location-online.js';
import { originalsChoice, setDragOriginals } from './drag-tray.js';
import { changeFolder, shortPath } from './finish.js';
import { t } from './i18n.js';
import { emit, hasStep, state } from './state.js';
import { showTour } from './tour.js';

const STEPS: [step: FlowStep, sign: IconName][] = [['cull', 'keep'], ['develop', 'film'], ['share', 'cloud'], ['backup', 'disk']];
const PLACES: DevelopPlace[] = ['folder', 'original'];
const ALL = Object.fromEntries(STEPS.map(([name]) => [name, true])) as Flow;
const isMac = () => state.env.platform === 'darwin';

async function save(patch: Partial<Settings>) {
  Object.assign(state.settings, await window.ft.setSettings(patch));
  emit('settings');
}

function choice(props: Props<HTMLInputElement>, name: IconName | null, title: string, text: string) {
  return h('label.choice', null, h('input', props), name && icon(name), h('span', null, h('strong', null, title), h('span.dim', null, text)));
}

/** The two questions; `redraw` is called after an answer that changes what is asked. */
const questions = (redraw: () => void) => [
  h('div.choices', null, STEPS.map(([name, sign]) => choice({
    type: 'checkbox', checked: hasStep(name), onchange: (e) => save({ flow: { ...ALL, ...state.settings.flow, [name]: e.target.checked } }).then(redraw),
  }, sign, t(`flow_${name}`), t(name === 'develop' && !isMac() ? 'macOnly' : `flow_${name}Text`)))),
  hasStep('develop') && isMac() && h('section.places', null, h('h3', null, t('placeTitle')), PLACES.map((place) => choice({
    type: 'radio', name: 'place', checked: state.settings.developPlace === place, onchange: () => save({ developPlace: place }).then(redraw),
  }, null, t(`place_${place}`), t(`place_${place}Text`)))),
];

/** Asked once; closing it without an answer shows everything. */
export async function askFlow() {
  const body = h('div.sheet-body');
  const draw = () => body.replaceChildren(...questions(draw).filter(Boolean) as HTMLElement[]);
  const dialog: HTMLDialogElement = h('dialog.sheet.setup', null,
    h('header', null, h('h2', null, t('flowTitle')), h('p.dim', null, t('flowLead'))), body,
    h('footer', null, h('p.note', null, t('flowNote')), h('button.primary.big', { onclick: () => dialog.close() }, t('flowGo'))));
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
    h('div.destination-text', null, h('strong', null, t(name)), h('span.dim', null, t(`${name}Hint`))),
    h('span.path', { title: state.settings[name] }, shortPath(state.settings[name])),
    h('button', { onclick: async () => { if (await changeFolder(name)) draw(); } }, t('change')));
  function draw() {
    const top = body.scrollTop;
    body.replaceChildren(...[
      h('h3', null, t('flowTitle')), ...questions(draw),
      hasStep('share') && h('h3', null, t('dragTitle')),
      hasStep('share') && originalsChoice(h('input', { type: 'checkbox', checked: state.settings.dragOriginals, onchange: (e) => setDragOriginals(e.target.checked).then(draw) })),
      hasStep('share') && dragLocationChoice(draw),
      ...(onlineChoice(draw) || []),
      h('h3', null, t('destinations')), folder('developDir'), folder('backupDir'), folder('uploadDir'), folder('rejectsDir'),
    ].filter(Boolean) as HTMLElement[]);
    body.scrollTop = top;
  }
  const dialog: HTMLDialogElement = h('dialog.sheet.setup', null,
    h('header', null, h('h2', null, t('settingsTitle')), h('p.dim', null, t('flowLead'))), body,
    h('footer', null, h('button', { onclick: () => { dialog.close(); showTour(); } }, icon('help'), t('tourAgain')), h('span.space'), h('button.primary', { onclick: () => dialog.close() }, t('done'))));
  draw();
  const closed = openDialog(dialog);
  dialog.querySelector<HTMLElement>('footer .primary')!.focus();
  return closed;
}
