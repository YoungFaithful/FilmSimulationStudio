// The recipe library: a shelf of film canisters. The user's own looks first, then the recipes that come with the app.
import { h, icon } from './dom.js';
import { applyLook } from './develop.js';
import { canister, filmColour, filmLabel, setArtwork } from './films.js';
import { getLocale, t } from './i18n.js';
import { lookSheet } from './look-text.js';
import { askName } from './prompt.js';
import { SEND_TO_CAMERA, sendToCamera } from './send-to-camera.js';
import { on, setMode, state } from './state.js';

const { ft } = window;
const root = document.getElementById('library');
const shelf = h('div.library-scroll');
const tagBar = h('nav.filters');
let recipes = [];
let looks = [];
let tag = null;
let back = 'grid';
let toast = () => {};
const sheet = h('dialog.sheet.recipe');

const lang = () => (getLocale().toLowerCase().startsWith('de') ? 'de' : 'en');
const local = (recipe, field) => recipe[`${field}_${lang()}`] || recipe[`${field}_en`] || '';
const lookOf = (entry) => entry.look || { film: entry.film, ...entry.settings };

export async function initLibrary(options) {
  toast = options.toast;
  root.append(
    h('header.loupe-top', null,
      h('button.quiet', { onclick: closeLibrary }, icon('back'), t('close')),
      h('span'),
      h('div.loupe-right', null, h('button.quiet', { onclick: importLooks }, t('importLooks')), h('button.quiet', { onclick: exportLooks }, t('exportLooks')))),
    shelf);
  document.body.append(sheet);
  sheet.addEventListener('click', (event) => { if (event.target === sheet) sheet.close(); });
  let mode = state.mode;
  on('mode', (next) => {
    if (next === 'library') {
      back = mode;
      load().then(() => { shelf.scrollTop = 0; });
    }
    mode = next;
  });
  setArtwork((await ft.getLibrary()).art);
}

export const closeLibrary = () => setMode(back === 'library' || (back !== 'welcome' && !state.source) ? 'welcome' : back);

async function load() {
  ({ recipes, looks } = await ft.getLibrary());
  draw();
}

function draw() {
  const tags = [...new Set(recipes.flatMap((r) => r.tags))].sort((a, b) => tagName(a).localeCompare(tagName(b)));
  tagBar.replaceChildren(...[null, ...tags].map((name) => h(`button.filter${name === tag ? '.active' : ''}`, { onclick: () => { tag = name; draw(); } }, name ? tagName(name) : t('allTags'))));
  const shown = recipes.filter((r) => !tag || r.tags.includes(tag));
  shelf.replaceChildren(
    h('div.library-lead', null, h('h1', null, t('libraryTitle')), h('p.dim', null, t('libraryLead'))),
    h('section', null, h('h2', null, t('myLooks'), h('span.count', null, looks.length || '')),
      looks.length ? h('div.shelf', null, looks.map((look, i) => card(look, i))) : h('p.no-looks', null, t('noLooks'))),
    h('section', null, h('h2', null, t('recipes'), h('span.count', null, shown.length)), tagBar,
      shown.length ? h('div.shelf', null, shown.map((r) => card(r, recipes.indexOf(r)))) : h('p.no-looks', null, t('noRecipes'))));
}

const tagName = (name) => t('tags')[name] || name;
/** Like the numbers along the edge of a film: 1, 1A, 2, 2A … */
const frameNumber = (index) => `${Math.floor(index / 2) + 1}${index % 2 ? 'A' : ''}`;

function card(entry, index) {
  const { film } = lookOf(entry);
  const element = h('button.recipe-card', { onclick: () => open(entry) },
    h('div.recipe-art', null, canister(film || null, { leader: true })),
    h('div.film-edge', null, h('span', null, film ? filmLabel(film) : ''), h('span', null, `▸ ${frameNumber(index)}`)),
    h('div.recipe-text', null, h('strong', null, entry.name), entry.tags && h('p', null, local(entry, 'description')),
      entry.tags && h('div.recipe-tags', null, entry.tags.map((name) => h('span', null, tagName(name))))));
  element.style.setProperty('--film', film ? filmColour(film) : '#555');
  return element;
}

function open(entry) {
  const own = Boolean(entry.look);
  const look = lookOf(entry);
  const canTry = Boolean(state.source && state.view.some((p) => p.raw));
  const act = (action) => async () => {
    try {
      await action();
    } catch {
      toast(t('lookFailed'), 'reject');
    }
  };
  let sure = false;
  const remove = h('button.quiet', {
    onclick: act(async () => {
      if (!sure) {
        sure = true;
        remove.replaceChildren(icon('trash'), t('deleteLookSure'));
        remove.classList.add('danger');
        return;
      }
      await ft.deleteLook(entry.id);
      sheet.close();
      await load();
    }),
  }, icon('trash'), t('deleteLook'));
  sheet.style.setProperty('--film', look.film ? filmColour(look.film) : '#555');
  sheet.replaceChildren(
    h('header.recipe-head', null, canister(look.film || null, { leader: true }),
      h('div', null, h('p.recipe-film', null, look.film ? filmLabel(look.film) : t('myLooks')), h('h2', null, entry.name),
        !own && h('p', null, local(entry, 'description')),
        !own && h('div.recipe-tags', null, entry.tags.map((name) => h('span', null, tagName(name)))))),
    h('div.sheet-body', null, lookSheet(look),
      !own && h('dl.recipe-hints', null,
        local(entry, 'best_for') && [h('dt', null, t('bestFor')), h('dd', null, local(entry, 'best_for'))],
        entry.exposure_hint && [h('dt', null, t('exposureHint')), h('dd', null, lang() === 'de' ? entry.exposure_hint.replace(' to ', ' bis ') : entry.exposure_hint)]),
      Number(look['dynamic-range']) > 100 && h('p.note', null, t('lookNeedsRange'))),
    h('footer', null,
      own && remove,
      own && h('button.quiet', {
        onclick: act(async () => {
          const name = await askName(t('renameTitle'), entry.name);
          if (!name) return;
          await ft.renameLook(entry.id, name);
          await load();
          open(looks.find((l) => l.id === entry.id));
        }),
      }, t('rename')),
      h('span.space'),
      h('button', { disabled: !SEND_TO_CAMERA, title: SEND_TO_CAMERA ? '' : t('comingSoon'), onclick: act(() => sendToCamera(look, 1)) }, t('sendToCamera')),
      !own && h('button', {
        onclick: act(async () => {
          const saved = await ft.saveLook(entry.name, look);
          await load();
          toast(t('savedLook', saved.name), 'keep');
          sheet.close();
        }),
      }, t('addToMine')),
      h('button.primary', {
        disabled: !canTry, title: canTry ? '' : t('tryOnHint'),
        onclick: () => {
          sheet.close();
          applyLook(look, entry.name);
          setMode('develop');
        },
      }, t('tryOn'))),
    !SEND_TO_CAMERA && h('p.note.coming-soon', null, t('comingSoon')));
  if (!sheet.open) sheet.showModal();
  sheet.querySelector('footer .primary').focus();
}

async function importLooks() {
  try {
    const count = await ft.importLooks();
    if (count === null) return;
    await load();
    toast(t('imported', count), 'keep', 3000);
  } catch {
    toast(t('importFailed'), 'reject', 4000);
  }
}

async function exportLooks() {
  try {
    if (await ft.exportLooks()) toast(t('exported'), 'keep');
  } catch {
    toast(t('lookFailed'), 'reject');
  }
}
