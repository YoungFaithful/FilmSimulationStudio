import type { Meta } from '../shared/types.js';
import { h } from './dom.js';
import { formatAperture, formatBytes, formatComp, formatFocal, formatShutter, formatStamp, grainText, isSet, shiftClock } from './format.js';
import { t, tv } from './i18n.js';
import { icon } from './icons.js';
import { isBackedUp, isStaged, type PagePhoto } from './state.js';

export type Row = [label: string, value: string | number | false | undefined | SVGSVGElement];

/** Content of the info panel for one photo. @param location the group from location.ts */
export function infoPanel(photo: PagePhoto, meta: Meta = {}, location: HTMLElement) {
  const signed = (v: number | undefined) => v !== undefined && `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
  const camera = [meta.make && !String(meta.model).includes(meta.make) ? meta.make : '', meta.model].filter(Boolean).join(' ');
  const focal = meta.focal && meta.focal35 && meta.focal35 !== meta.focal
    ? `${formatFocal(meta.focal)} ${t('equiv', Math.round(meta.focal35))}` : formatFocal(meta.focal);
  return [
    section(t('sLook'), [
      [t('iFilm'), meta.filmSim],
      [t('iDr'), meta.dynamicRange],
      [t('iGrain'), isSet(meta.grain) && grainText(meta.grain!)],
      [t('iChrome'), isSet(meta.colorChrome) && tv(meta.colorChrome)],
      [t('iChromeBlue'), isSet(meta.colorChromeBlue) && tv(meta.colorChromeBlue)],
      [t('iHighlight'), signed(meta.highlight)],
      [t('iShadow'), signed(meta.shadow)],
      [t('iWb'), tv(meta.whiteBalance)],
    ]),
    section(t('iExposure'), [
      [t('iFocal'), focal],
      [t('iAperture'), formatAperture(meta.fnumber)],
      [t('iShutter'), formatShutter(meta.exposure)],
      [t('iIso'), meta.iso],
      [t('iComp'), formatComp(meta.expComp)],
      [t('iDrive'), tv(meta.driveMode)],
    ]),
    section(t('iCamera'), [
      ...(photo.shiftMin
        ? [[t('iCameraTime'), formatStamp(shiftClock(photo.time, -photo.shiftMin))], [t('iCorrected'), formatStamp(photo.time)]] as Row[]
        : [[t('iTime'), formatStamp(photo.time)]] as Row[]),
      [t('iCamera'), camera],
      [t('iLens'), meta.lens],
      [t('iSize'), meta.width && `${meta.width} × ${meta.height}`],
      [t('iRating'), meta.rating! > 0 && '★'.repeat(Math.min(5, meta.rating!))],
    ]),
    location,
    section(t('iFiles'), [...photo.files.map((f) => [f.name, formatBytes(f.size)] as Row), ...photo.versions.filter((v) => v.place === 'folder').map((v) => [v.name, t('inFolder')] as Row)]),
    section(t('iHistory'), [
      [t('backedUp'), isBackedUp(photo) && icon('done')],
      [t('staged'), isStaged(photo) && icon('done')],
    ]),
  ].filter(Boolean) as HTMLElement[];
}

function section(title: string, rows: Row[]) {
  const filled = rows.filter(([, value]) => value || value === 0);
  if (!filled.length) return null;
  return h('section', null, h('h3', null, title), rowList(filled));
}
export const rowList = (rows: Row[]) => h('dl', null, rows.map(([label, value]) => [h('dt', null, label), h('dd', null, value)]));
