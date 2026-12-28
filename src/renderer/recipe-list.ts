// The narrow list beside the picture in the photo lab: one click tries a look on the photo. The full library is elsewhere.
import type { Look } from '../core/look.mjs';
import type { Recipe, SavedLook } from '../shared/types.js';
import { h, icon } from './dom.js';
import { canister, filmLabel } from './films.js';
import { t } from './i18n.js';
import { lookOf, type LibraryEntry } from './look-text.js';

const ALL = '';
const OWN = 'own';

interface RowButton extends HTMLButtonElement { entry: LibraryEntry }
export type RecipeList = ReturnType<typeof createRecipeList>;

export function createRecipeList({ onPick, onLibrary, onClose }: { onPick: (look: Look, entry: LibraryEntry) => void; onLibrary: () => void; onClose: () => void }) {
  let looks: SavedLook[] = [];
  let recipes: Recipe[] = [];
  let shown: LibraryEntry[] = [];
  let active: { name: string; id?: string | undefined } = { name: '' };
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

  const tagName = (name: string) => t('tags')[name] || name;

  function setEntries(ownLooks: SavedLook[], allRecipes: Recipe[]) {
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
    const part = (title: 'myLooks' | 'recipes', entries: LibraryEntry[]) => entries.length > 0 && [h('h3', null, t(title)), entries.map(row)];
    list.replaceChildren(...[part('myLooks', own), part('recipes', others)].filter(Boolean).flat(2) as Element[]);
    if (!shown.length) list.append(h('p.note', null, t(tag === OWN ? 'noLooks' : 'noRecipes')));
    mark();
  }

  function row(entry: LibraryEntry) {
    const look = lookOf(entry);
    const button = h('button.recipe-row', { onclick: () => pick(entry), title: entry.name }, canister(look.film || null),
      h('span', null, h('strong', null, entry.name), h('span.dim', null, look.film ? filmLabel(look.film) : ''))) as RowButton;
    button.entry = entry;
    return button;
  }

  function pick(entry: LibraryEntry) {
    active = entry;
    mark();
    onPick(lookOf(entry), entry);
  }

  /** A look and a recipe can have the same name. The name decides only when the entry itself is not known or gone. */
  function activeIndex() {
    const index = shown.findIndex((entry) => entry.id === active.id);
    return index >= 0 ? index : shown.findIndex((entry) => entry.name === active.name);
  }

  function step(delta: number) {
    if (!shown.length || !isPossible) return;
    const index = activeIndex();
    const next = index < 0 ? (delta > 0 ? 0 : shown.length - 1) : index + delta;
    if (shown[next]) pick(shown[next]);
  }

  function mark() {
    const index = activeIndex();
    for (const button of list.querySelectorAll<RowButton>('.recipe-row')) {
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
    setActive(next: { name: string; id?: string | undefined }, possible: boolean) {
      if (next.name === active.name && next.id === active.id && possible === isPossible) return;
      active = next;
      isPossible = possible;
      mark();
    },
  };
}
