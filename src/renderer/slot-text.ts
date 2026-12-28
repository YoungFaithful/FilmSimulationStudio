// How the values of the camera's custom settings are written for people.
import { filmById, OTHER_FILMS, type SettingKey } from '../core/look.mjs';
import { isIdle, settingOf, signedValue, WB_KELVIN, type SlotField } from '../core/slots.mjs';
import type { SlotValues } from '../shared/types.js';
import { t } from './i18n.js';
import { settingName, valueText } from './look-text.js';

const NAMES: Partial<Record<SlotField, SettingKey>> = {
  dynamicRange: 'dynamic-range', film: 'film', grain: 'grain', colourChrome: 'colour-chrome', chromeBlue: 'fx-blue', smoothSkin: 'smooth-skin', whiteBalance: 'wb', kelvin: 'kelvin', highlight: 'highlight',
  shadow: 'shadow', colour: 'colour', sharpness: 'sharpness', noiseReduction: 'nr', clarity: 'clarity', lensOptimizer: 'lens-optimizer', colourSpace: 'colour-space',
};
export const fieldName = (field: SlotField) => (NAMES[field] ? settingName(NAMES[field]!) : (t('slotFields') as Partial<Record<SlotField, string>>)[field]!);
export const fieldNames = (fields: readonly SlotField[]) => fields.map(fieldName).join(', ');

const plusMinus = (value: number) => valueText('sharpness', String(value)); // "+1.5"
const SIZE: Record<number, string> = { 7: 'L 3:2' };
const QUALITY: Record<number, string> = { 4: 'RAW + FINE', 5: 'RAW + NORMAL' };
const PRIORITY: Record<number, string> = { 0: 'off', 1: 'weak', 2: 'strong', 0x8000: 'auto' };

export function fieldText(field: SlotField, values: SlotValues): string {
  const raw = values[field];
  const unknown = () => t('camUnknownValue', `0x${raw.toString(16).toUpperCase().padStart(4, '0')}`);
  const option = (name: string | undefined) => (name ? t('options')[name]! : unknown());
  const setting = settingOf(field, values);
  if (setting) return valueText(...setting);
  switch (field) {
    case 'film': return OTHER_FILMS[raw] ?? unknown();
    case 'imageSize': return SIZE[raw] ?? unknown();
    case 'quality': return QUALITY[raw] ?? unknown();
    case 'dynamicRange': return option(raw === 0xffff ? 'auto' : undefined);
    case 'rangePriority': return option(PRIORITY[raw]);
    case 'monoWarmCool': case 'monoMagentaGreen': return plusMinus(signedValue(raw) / 10);
    case 'wbShiftRed': case 'wbShiftBlue': return plusMinus(signedValue(raw));
    case 'whiteBalance': return raw === WB_KELVIN ? t('kelvinMode') : raw >= 0x8008 && raw <= 0x800a ? t('camCustomWb', raw - 0x8007) : unknown();
    case 'kelvin': return `${raw} K`;
    default: return unknown();
  }
}

/** The film simulation, also those a look cannot hold. */
export const filmText = (values: SlotValues) => fieldText('film', values);
/** For the canister; ACROS stands for its filters too. `null` for the others. */
export const filmOf = (values: SlotValues) => {
  const setting = settingOf('film', values);
  return setting ? filmById(setting[1])!.id : values.film >= 13 && values.film <= 15 ? 'acros' : null;
};

const SHOWN: SlotField[] = ['rangePriority', 'dynamicRange', 'whiteBalance', 'highlight', 'shadow', 'colour', 'sharpness', 'noiseReduction', 'clarity', 'grain', 'colourChrome', 'chromeBlue', 'smoothSkin', 'monoWarmCool', 'monoMagentaGreen'];
const NEUTRAL: Partial<Record<SlotField, number[]>> = { noiseReduction: [0x2000], grain: [1, 6, 7], colourChrome: [1], chromeBlue: [1], smoothSkin: [1], dynamicRange: [], whiteBalance: [] };
/** What makes this slot different from a neutral one, for its card. */
export const keyValues = (values: SlotValues): [name: string, value: string][] => SHOWN
  .filter((field) => !isIdle(field, values) && !(NEUTRAL[field] ?? [0]).includes(values[field]))
  .map((field) => {
    if (field !== 'whiteBalance') return [fieldName(field), fieldText(field, values)];
    const [red, blue] = [values.wbShiftRed, values.wbShiftBlue].map(signedValue) as [number, number];
    const mode = values.whiteBalance === WB_KELVIN ? fieldText('kelvin', values) : fieldText(field, values);
    return [fieldName(field), red || blue ? `${mode}  ${valueText('wb-shift', `${red}:${blue}`).replaceAll(' ', '\u00a0')}` : mode];
  });
