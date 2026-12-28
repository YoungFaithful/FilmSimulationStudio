// "What do you want to do?": which steps the app shows, asked once at the start, and the settings with the same questions.
import { h, icon, openDialog } from './dom.js';
import { changeFolder, shortPath } from './finish.js';
import { t } from './i18n.js';
import { emit, hasStep, state } from './state.js';
import { showTour } from './tour.js';

const STEPS = [['cull', 'keep'], ['develop', 'film'], ['share', 'cloud'], ['backup', 'disk']];
const PLACES = ['folder', 'original'];
const ALL = Object.fromEntries(STEPS.map(([name]) => [name, true]));
const isMac = () => state.env.platform === 'darwin';

async function save(patch) {
  Object.assign(state.settings, await window.ft.setSettings(patch));
  emit('settings');
}

function choice(props, name, title, text) {
  return h('label.choice', null, h('input', props), name && icon(name), h('span', null, h('strong', null, title), h('span.dim', null, text)));
}

/** The two questions; `redraw` is called after an answer that changes what is asked. */
const questions = (redraw) => [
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
  const draw = () => body.replaceChildren(...questions(draw).filter(Boolean));
  const dialog = h('dialog.sheet.setup', null,
    h('header', null, h('h2', null, t('flowTitle')), h('p.dim', null, t('flowLead'))), body,
    h('footer', null, h('p.note', null, t('flowNote')), h('button.primary.big', { onclick: () => dialog.close() }, t('flowGo'))));
  draw();
  const closed = openDialog(dialog);
  dialog.querySelector('.primary').focus();
  await closed;
  if (!state.settings.flow) await save({ flow: ALL });
}

export async function firstRun() {
  if (!state.settings.flow) await askFlow();
  if (!state.settings.tourDone) await showTour();
}

/** @returns {Promise<unknown>} settles when it is closed */
export function openSettings() {
  const body = h('div.sheet-body');
  const folder = (name) => h('div.destination', null,
    h('div.destination-text', null, h('strong', null, t(name)), h('span.dim', null, t(`${name}Hint`))),
    h('span.path', { title: state.settings[name] }, shortPath(state.settings[name])),
    h('button', { onclick: async () => { if (await changeFolder(name)) draw(); } }, t('change')));
  function draw() {
    const top = body.scrollTop;
    body.replaceChildren(...[
      h('h3', null, t('flowTitle')), ...questions(draw),
      h('h3', null, t('destinations')), folder('developDir'), folder('backupDir'), folder('uploadDir'), folder('rejectsDir'),
    ].filter(Boolean));
    body.scrollTop = top;
  }
  const dialog = h('dialog.sheet.setup', null,
    h('header', null, h('h2', null, t('settingsTitle')), h('p.dim', null, t('flowLead'))), body,
    h('footer', null, h('button', { onclick: () => { dialog.close(); showTour(); } }, icon('help'), t('tourAgain')), h('span.space'), h('button.primary', { onclick: () => dialog.close() }, t('done'))));
  draw();
  const closed = openDialog(dialog);
  dialog.querySelector('footer .primary').focus();
  return closed;
}
