// The recipe library: a shelf of film canisters. The user's own looks first, then the recipes that come with the app.
import type { Recipe, SavedLook } from '../shared/types.js';
import { h, type Child } from './dom.js';
import { applyLook } from './develop.js';
import type { Toast } from './drag-tray.js';
import { canister, filmColour, filmLabel } from './films.js';
import { getLocale, t, type TextKey } from './i18n.js';
import { icon } from './icons.js';
import { lookOf, lookSheet, type LibraryEntry } from './look-text.js';
import { askName } from './prompt.js';
import { SEND_TO_CAMERA, sendToCamera } from './send-to-camera.js';
import { emit, on, setMode, state, type Mode } from './state.js';

const { ft } = window;
const root = document.getElementById('library')!;
const shelf = h('div.library-scroll');
const tagBar = h('nav.filters');
let recipes: Recipe[] = [];
let looks: SavedLook[] = [];
let tag: string | null = null;
let back: Mode = 'grid';
let toast: Toast = () => {};
const sheet = h('dialog.sheet.recipe');

const lang = () => (getLocale().toLowerCase().startsWith('de') ? 'de' : 'en');
const local = (recipe: LibraryEntry, field: 'description' | 'best_for' | 'exposure_hint') => recipe[`${field}_${lang()}`] || recipe[`${field}_en`] || '';
const tagList = (entry: LibraryEntry) => h('div.recipe-tags', null, entry.tags!.map((name) => h('span', null, tagName(name))));
const showFilm = (element: HTMLElement, film: string | undefined) => element.style.setProperty('--film', film ? filmColour(film) : '#555');
/** Runs an action and says so when it fails. */
const act = (action: () => Promise<unknown>, failed: 'lookFailed' | 'importFailed' = 'lookFailed', duration?: number) => () => action().catch(() => toast(t(failed), 'reject', duration));

export function initLibrary(options: { toast: Toast }) {
  toast = options.toast;
  root.append(
    h('header.loupe-top', null,
      h('button.quiet', { onclick: closeLibrary }, icon('back'), t('close')),
      h('span'),
      h('div.loupe-right', null, h('button.quiet', { onclick: runImport }, t('importLooks')), h('button.quiet', { onclick: runExport }, t('exportLooks')))),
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
}

export const closeLibrary = () => setMode(back === 'develop' ? 'develop' : state.source ? back : 'welcome');
export const runImport = act(importLooks, 'importFailed', 4000);
export const runExport = act(exportLooks);

async function load() {
  ({ recipes, looks } = await ft.getLibrary());
  emit('looks');
  draw();
}

function draw() {
  const tags = [...new Set(recipes.flatMap((r) => r.tags))].sort((a, b) => tagName(a).localeCompare(tagName(b)));
  tagBar.replaceChildren(...[null, ...tags].map((name) => h(`button.filter${name === tag ? '.active' : ''}`, { onclick: () => { tag = name; draw(); } }, name ? tagName(name) : t('allTags'))));
  const shown = recipes.filter((r) => !tag || r.tags.includes(tag));
  const section = (title: TextKey, count: number | string, bar: Child, cards: Element[], empty: TextKey) => h('section', null, h('h2', null, t(title) as string, h('span.count', null, count)), bar,
    cards.length ? h('div.shelf', null, cards) : h('p.no-looks', null, t(empty) as string));
  shelf.replaceChildren(
    h('div.library-lead', null, h('h1', null, t('libraryTitle')), h('p.dim', null, t('libraryLead'))),
    section('myLooks', looks.length || '', null, looks.map(card), 'noLooks'),
    section('recipes', shown.length, tagBar, shown.map((r) => card(r, recipes.indexOf(r))), 'noRecipes'));
}

const tagName = (name: string) => t('tags')[name] || name;
/** Like the numbers along the edge of a film: 1, 1A, 2, 2A … */
const frameNumber = (index: number) => `${Math.floor(index / 2) + 1}${index % 2 ? 'A' : ''}`;

function card(entry: LibraryEntry, index: number) {
  const { film } = lookOf(entry);
  const element = h('button.recipe-card', { onclick: () => open(entry) },
    h('div.recipe-art', null, canister(film || null, { leader: true })),
    h('div.film-edge', null, h('span', null, film ? filmLabel(film) : ''), h('span', null, `▸ ${frameNumber(index)}`)),
    h('div.recipe-text', null, h('strong', null, entry.name), entry.tags && [h('p', null, local(entry, 'description')), tagList(entry)]));
  showFilm(element, film);
  return element;
}

function open(entry: LibraryEntry) {
  const own = Boolean(entry.look);
  const look = lookOf(entry);
  const canTry = Boolean(state.source && state.view.some((p) => p.raw));
  const remove: HTMLButtonElement = h('button.quiet', {
    onclick: act(async () => {
      if (!remove.classList.contains('danger')) {
        remove.classList.add('danger');
        return (remove.lastChild as Text).replaceWith(t('deleteLookSure'));
      }
      await ft.deleteLook(entry.id);
      sheet.close();
      await load();
    }),
  }, icon('trash'), t('deleteLook'));
  const hint = (title: 'bestFor' | 'exposureHint', field: 'best_for' | 'exposure_hint') => local(entry, field) && [h('dt', null, t(title)), h('dd', null, local(entry, field))];
  showFilm(sheet, look.film);
  sheet.replaceChildren(
    h('header.recipe-head', null, canister(look.film || null, { leader: true }),
      h('div', null, h('p.recipe-film', null, look.film ? filmLabel(look.film) : t('myLooks')), h('h2', null, entry.name),
        !own && [h('p', null, local(entry, 'description')), tagList(entry)])),
    h('div.sheet-body', null, lookSheet(look),
      !own && h('dl.recipe-hints', null, hint('bestFor', 'best_for'), hint('exposureHint', 'exposure_hint')),
      Number(look['dynamic-range']) > 100 && h('p.note', null, t('lookNeedsRange'))),
    h('footer', null,
      own && remove,
      own && h('button.quiet', {
        onclick: act(async () => {
          const name = await askName(t('renameTitle'), entry.name);
          if (!name) return;
          await ft.renameLook(entry.id, name);
          await load();
          open(looks.find((l) => l.id === entry.id)!);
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
          applyLook(look, entry);
        },
      }, t('tryOn'))),
    (!SEND_TO_CAMERA && h('p.note.coming-soon', null, t('comingSoon'))) as HTMLElement);
  if (!sheet.open) sheet.showModal();
  sheet.querySelector<HTMLElement>('footer .primary')!.focus();
}

async function importLooks() {
  const count = await ft.importLooks();
  if (count === null) return;
  await load();
  toast(t('imported', count), 'keep', 3000);
}

async function exportLooks() {
  if (await ft.exportLooks()) toast(t('exported'), 'keep');
}
