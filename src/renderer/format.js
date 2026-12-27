import { getLocale, t, tv } from './i18n.js';

const cache = new Map();
function dateFormat(name, options) {
  const id = `${getLocale()}|${name}`;
  if (!cache.has(id)) cache.set(id, new Intl.DateTimeFormat(getLocale(), options));
  return cache.get(id);
}

export const formatDay = (ms) =>
  dateFormat('day', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(ms);
export const formatTime = (ms) => dateFormat('time', { hour: 'numeric', minute: '2-digit' }).format(ms);
export const formatStamp = (ms) =>
  dateFormat('stamp', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(ms);

export const formatMinute = (ms) =>
  dateFormat('minute', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(ms);

/** Moves the clock reading, also across a change to or from summer time. */
export function shiftClock(ms, minutes) {
  const date = new Date(ms);
  date.setMinutes(date.getMinutes() + minutes);
  return date.getTime();
}

/** 90 -> "+1 h 30 min" */
export function formatShift(minutes) {
  const abs = Math.abs(minutes);
  const parts = [abs >= 60 && `${Math.floor(abs / 60)} h`, (abs % 60 || !abs) && `${abs % 60} min`].filter(Boolean);
  return `${minutes < 0 ? '−' : '+'}${parts.join(' ')}`;
}

/** Identifies the local calendar day. */
export function dayKey(ms) {
  const d = new Date(ms);
  return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
}

export const formatNumber = (n, digits = 0) =>
  new Intl.NumberFormat(getLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '–';
  if (bytes >= 1e12) return `${formatNumber(bytes / 1e12, 1)} TB`;
  if (bytes >= 1e10) return `${formatNumber(bytes / 1e9)} GB`;
  if (bytes >= 1e9) return `${formatNumber(bytes / 1e9, 1)} GB`;
  if (bytes >= 1e6) return `${formatNumber(bytes / 1e6)} MB`;
  return `${formatNumber(Math.ceil(bytes / 1e3))} KB`;
}

export function formatShutter(value) {
  if (typeof value !== 'number') return value ? `${value} s` : '';
  if (value <= 0) return '';
  if (value < 0.3) return `1/${formatNumber(Math.round(1 / value))} s`;
  return `${formatNumber(value, value < 10 && value % 1 ? 1 : 0)} s`;
}

const trimmed = (n) => new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 1 }).format(n);

export const formatAperture = (value) => (value ? `f/${trimmed(value)}` : '');
export const formatFocal = (value) => (value ? `${trimmed(value)} mm` : '');
export function formatComp(value) {
  if (typeof value !== 'number') return '';
  const rounded = Math.round(value * 10) / 10;
  if (!rounded) return '±0 EV';
  return `${rounded > 0 ? '+' : '−'}${trimmed(Math.abs(rounded))} EV`;
}

/** Off-like values say nothing worth showing next to a photo. */
export const isSet = (value) => value !== undefined && value !== null && value !== '' && !/^(off|none|0)$/i.test(String(value));

/** 'Weak Small' -> 'weak/small' */
export const grainText = (grain) => grain.split(' ').map(tv).join('/');

/** The line photographers look for: "Classic Chrome · DR200 · Grain weak/small". */
export function filmLine(meta) {
  if (!meta) return [];
  const parts = [];
  if (meta.filmSim) parts.push(meta.filmSim);
  if (isSet(meta.dynamicRange)) parts.push(String(meta.dynamicRange));
  if (isSet(meta.grain)) parts.push(`${t('grain')} ${grainText(meta.grain)}`);
  return parts;
}

export function exposureLine(meta) {
  if (!meta) return [];
  return [
    formatFocal(meta.focal),
    formatAperture(meta.fnumber),
    formatShutter(meta.exposure),
    meta.iso ? `ISO ${meta.iso}` : '',
    meta.expComp ? formatComp(meta.expComp) : '',
  ].filter(Boolean);
}
