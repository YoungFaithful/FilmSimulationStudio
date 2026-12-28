// How looks are written for people: values, groups, and the sheet with all values of a look.
import type { Look, SettingKey } from '../core/look.mjs';
import type { Recipe, SavedLook } from '../shared/types.js';
import { h } from './dom.js';
import { filmLabel } from './films.js';
import { trimmed } from './format.js';
import { t, type TextKey } from './i18n.js';

/** Settings by panel, in the order of the "Develop" view. */
/** Panels of the photo lab. */
export type GroupName = Extract<TextKey, 'gFilm' | 'gBasic' | 'gWb' | 'gTone' | 'gColour' | 'gDetail' | 'gLooks' | 'gOutput'>;
type Group = [name: GroupName, keys: SettingKey[]];
export const GROUPS: Group[] = [
  ['gFilm', ['film']],
  ['gBasic', ['push-pull', 'dynamic-range']],
  ['gWb', ['wb', 'kelvin', 'wb-shift']],
  ['gTone', ['highlight', 'shadow']],
  ['gColour', ['colour', 'colour-chrome', 'fx-blue']],
  ['gDetail', ['sharpness', 'nr', 'clarity', 'grain', 'smooth-skin', 'lens-optimizer']],
];
/** What the library shows: a look of the user, or a recipe. */
export type LibraryEntry = (SavedLook & Partial<Omit<Recipe, keyof SavedLook>>) | (Recipe & { look?: never });
/** The numbers in a recipe become text once it is applied, see cleanLook(). */
export const lookOf = (entry: LibraryEntry) => (entry.look || { film: entry.film, ...entry.settings }) as Look;

export const settingName = (key: SettingKey) => t('settings')[key];

const THIRDS: Record<string, string> = { 0.33: '⅓', 0.67: '⅔' };
/** 1.5 -> "+1,5", exposure 1.33 -> "+1⅓" */
function signed(value: string | undefined, thirds?: boolean) {
  const number = Number(value);
  if (!number) return '0';
  const sign = number > 0 ? '+' : '−';
  const abs = Math.abs(number);
  const rest = THIRDS[(abs % 1).toFixed(2)];
  if (thirds && rest) return `${sign}${Math.floor(abs) || ''}${rest}`;
  return sign + trimmed(abs);
}

export function valueText(key: SettingKey, value: string | null | undefined) {
  if (value === null || value === undefined) return '–';
  if (key === 'film') return filmLabel(value);
  if (key === 'push-pull') return `${signed(value, true)} EV`;
  if (key === 'dynamic-range') return `DR${value}`;
  if (key === 'kelvin') return `${value} K`;
  if (key === 'wb-shift') {
    const [red, blue] = value.split(':');
    return `R ${signed(red)}  B ${signed(blue)}`;
  }
  return t('options')[value] ?? signed(value);
}

/** All values of a look, grouped like the panels. */
export function lookSheet(look: Look) {
  return h('div.look-sheet', null, ([...GROUPS, ['gOutput', ['colour-space']]] as Group[]).map(([group, keys]) => {
    const own = keys.filter((key) => look[key] !== undefined);
    return own.length > 0 && h('section', null, h('h3', null, t(group)),
      h('dl', null, own.map((key) => [h('dt', null, settingName(key)), h('dd', null, valueText(key, look[key]))])));
  }));
}
