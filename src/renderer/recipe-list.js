// The narrow list beside the picture in the photo lab: one click tries a look on the photo. The full library is elsewhere.
import { h, icon } from './dom.js';
import { canister, filmLabel } from './films.js';
import { t } from './i18n.js';
import { lookOf } from './look-text.js';

const ALL = '';
const OWN = 'own';

/**
 * @param {object} options
 * @param {(look: object, name: string) => void} options.onPick
 * @param {() => void} options.onLibrary @param {() => void} options.onClose
 * @returns {{ element: Element, setEntries: (looks: object[], recipes: object[]) => void, setActive: (name: string, isPossible: boolean) => void, step: (delta: number) => void }}
 */
export function createRecipeList({ onPick, onLibrary, onClose }) {
  let looks = [];
  let recipes = [];
  let shown = [];
  let active = '';
  let isPossible = false;
  const filter = h('select', { aria: t('filterRecipes'), title: t('filterRecipes'), onchange: () => { filter.blur(); draw(); } });
  const list = h('div.recipe-rows');
  const up = h('button.icon-only', { title: `${t('previousRecipe')} (↑)`, aria: t('previousRecipe'), onclick: () => step(-1) }, icon('up'));
  const down = h('button.icon-only', { title: `${t('nextRecipe')} (↓)`, aria: t('nextRecipe'), onclick: () => step(1) }, icon('down'));
  const element = h('aside.recipe-list', null,
    h('header', null, h('h2', null, t('library')), h('button.quiet.icon-only', { title: `${t('hideRecipes')} (R)`, aria: t('hideRecipes'), onclick: onClose }, icon('reject'))),
    h('div.recipe-tools', null, filter, up, down),
    list,
    h('footer', null, h('p.note', null, t('recipeListHint')), h('button', { onclick: onLibrary }, icon('film'), t('openLibrary'))));

  const tagName = (name) => t('tags')[name] || name;

  function setEntries(ownLooks, allRecipes) {
    looks = ownLooks;
    recipes = allRecipes;
    const before = filter.value;
    const tags = [...new Set(recipes.flatMap((r) => r.tags))].sort((a, b) => tagName(a).localeCompare(tagName(b)));
    filter.replaceChildren(h('option', { value: ALL }, t('allLooks')), h('option', { value: OWN }, t('myLooks')), ...tags.map((name) => h('option', { value: name }, tagName(name))));
    filter.value = before;
    if (filter.selectedIndex < 0) filter.value = ALL;
    draw();
  }

  function draw() {
    const tag = filter.value;
    const own = tag === ALL || tag === OWN ? looks : [];
    const others = tag === OWN ? [] : recipes.filter((r) => !tag || r.tags.includes(tag));
    shown = [...own, ...others];
    const part = (title, entries) => entries.length > 0 && [h('h3', null, t(title)), entries.map(row)];
    list.replaceChildren(...[part('myLooks', own), part('recipes', others)].filter(Boolean).flat(2));
    if (!shown.length) list.append(h('p.note', null, t(tag === OWN ? 'noLooks' : 'noRecipes')));
    mark();
  }

  function row(entry) {
    const look = lookOf(entry);
    const button = h('button.recipe-row', { onclick: () => pick(entry), title: entry.name }, canister(look.film || null),
      h('span', null, h('strong', null, entry.name), h('span.dim', null, look.film ? filmLabel(look.film) : '')));
    button.entry = entry;
    return button;
  }

  function pick(entry) {
    active = entry.name;
    mark();
    onPick(lookOf(entry), entry.name);
  }

  function step(delta) {
    if (!shown.length || !isPossible) return;
    const index = shown.findIndex((entry) => entry.name === active);
    const next = index < 0 ? (delta > 0 ? 0 : shown.length - 1) : index + delta;
    if (shown[next]) pick(shown[next]);
  }

  function mark() {
    const index = shown.findIndex((entry) => entry.name === active);
    for (const button of list.querySelectorAll('.recipe-row')) {
      const isActive = index >= 0 && button.entry === shown[index];
      button.classList.toggle('active', isActive);
      button.ariaPressed = String(isActive);
      button.disabled = !isPossible;
      if (isActive) button.scrollIntoView({ block: 'nearest' });
    }
    up.disabled = !isPossible || index === 0;
    down.disabled = !isPossible || index === shown.length - 1;
  }

  return {
    element, setEntries, step,
    setActive(name, possible) {
      if (name === active && possible === isPossible) return;
      active = name;
      isPossible = possible;
      mark();
    },
  };
}
