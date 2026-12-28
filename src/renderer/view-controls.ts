// Small groups of buttons used by several views.
import { h, icon } from './dom.js';
import { hotkey } from './format.js';
import { t } from './i18n.js';
import { setMode } from './state.js';
import type { Zoom } from './zoom.js';

/** Overview or single photo. @param active where this switch is shown */
export const viewSwitch = (active: 'grid' | 'loupe') => h('div.segments.view-switch', { role: 'group' }, ([['grid', 'grid', t('grid'), 'Esc'], ['loupe', 'single', t('single'), '↩']] as const).map(
  ([mode, sign, label, key]) => h(`button${mode === active ? '.active' : ''}`, { title: `${label} (${hotkey(key)})`, ariaPressed: String(mode === active), onclick: () => setMode(mode) }, icon(sign), label)));

/** Zoom out, the current zoom, zoom in. @param pill shows the zoom; a click changes it */
export const zoomBar = (zoom: Pick<Zoom, 'step'>, pill: HTMLElement) => h('div.zoom-bar', null,
  h('button.icon-only', { title: `${t('zoomOut')} (−)`, aria: t('zoomOut'), onclick: () => zoom.step(-1) }, icon('minus')), pill,
  h('button.icon-only', { title: `${t('zoomIn')} (+)`, aria: t('zoomIn'), onclick: () => zoom.step(1) }, icon('plus')));
