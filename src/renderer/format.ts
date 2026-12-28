import type { Meta } from '../shared/types.js';
import { getLocale, t, tv } from './i18n.js';
import { state } from './state.js';

/** The formatter is expensive to create, so it is made once, at the first call: the locale is known by then. */
function dateFormat(options: Intl.DateTimeFormatOptions) {
  let format: Intl.DateTimeFormat | undefined;
  return (ms: number) => (format ??= new Intl.DateTimeFormat(getLocale(), options)).format(ms);
}

export const formatDay = dateFormat({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const formatTime = dateFormat({ hour: 'numeric', minute: '2-digit' });
export const formatStamp = dateFormat(
  { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const formatMinute = dateFormat({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Moves the clock reading, also across a change to or from summer time. */
export function shiftClock(ms: number, minutes: number) {
  const date = new Date(ms);
  return date.setMinutes(date.getMinutes() + minutes);
}

/** 90 -> "+1 h 30 min" */
export function formatShift(minutes: number) {
  const abs = Math.abs(minutes);
  const parts = [abs >= 60 && `${Math.floor(abs / 60)} h`, (abs % 60 || !abs) && `${abs % 60} min`].filter(Boolean);
  return `${minutes < 0 ? '−' : '+'}${parts.join(' ')}`;
}

/** Identifies the local calendar day. */
export function dayKey(ms: number) {
  const d = new Date(ms);
  return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
}

const formatNumber = (n: number, digits = 0) =>
  new Intl.NumberFormat(getLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes)) return '–';
  if (bytes >= 1e12) return `${formatNumber(bytes / 1e12, 1)} TB`;
  if (bytes >= 1e10) return `${formatNumber(bytes / 1e9)} GB`;
  if (bytes >= 1e9) return `${formatNumber(bytes / 1e9, 1)} GB`;
  if (bytes >= 1e6) return `${formatNumber(bytes / 1e6)} MB`;
  return `${formatNumber(Math.ceil(bytes / 1e3))} KB`;
}

export function formatShutter(value: number | undefined) {
  if (!(value! > 0)) return '';
  if (value! < 0.3) return `1/${formatNumber(Math.round(1 / value!))} s`;
  return `${formatNumber(value!, value! < 10 && value! % 1 ? 1 : 0)} s`;
}

export const trimmed = (n: number) => new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 1 }).format(n);

export const formatAperture = (value: number | undefined) => (value ? `f/${trimmed(value)}` : '');
export const formatFocal = (value: number | undefined) => (value ? `${trimmed(value)} mm` : '');
export function formatComp(value: number | undefined) {
  if (value === undefined) return '';
  const rounded = Math.round(value * 10) / 10;
  if (!rounded) return '±0 EV';
  return `${rounded > 0 ? '+' : '−'}${trimmed(Math.abs(rounded))} EV`;
}

/** Effects that are off say nothing worth showing next to a photo. */
export const isSet = (value: string | undefined) => Boolean(value) && value !== 'Off';

/** 'Weak Small' -> 'weak/small' */
export const grainText = (grain: string) => grain.split(' ').map(tv).join('/');

/** The line photographers look for: "Classic Chrome · DR200 · Grain weak/small". */
export const filmLine = (meta: Meta = {}) =>
  [meta.filmSim, meta.dynamicRange, isSet(meta.grain) && `${t('grain')} ${grainText(meta.grain!)}`].filter(Boolean) as string[];

export function exposureLine(meta: Meta = {}) {
  return [
    formatFocal(meta.focal),
    formatAperture(meta.fnumber),
    formatShutter(meta.exposure),
    meta.iso ? `ISO ${meta.iso}` : '',
    meta.expComp ? formatComp(meta.expComp) : '',
  ].filter(Boolean);
}

/** A key written for the Mac, such as '⇧⌘Z', as it is on this computer: 'Ctrl+Shift+Z'. */
export function hotkey(keys: string) {
  if (state.env.platform === 'darwin') return keys;
  const { ctrl, shift, enter, delete: del } = t('key');
  const rest = keys.replace(/[⌘⇧]/g, '').replace('↩', enter).replace('⌫', del);
  return [keys.includes('⌘') && ctrl, keys.includes('⇧') && shift, rest].filter(Boolean).join('+');
}
