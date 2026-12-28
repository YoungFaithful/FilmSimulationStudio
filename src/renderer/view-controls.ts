// Small groups of buttons used by several views.
import { h } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import type { Zoom } from './zoom.js';

/** Zoom out, the current zoom, zoom in. @param pill shows the zoom; a click changes it */
export const zoomBar = (zoom: Pick<Zoom, 'step'>, pill: HTMLElement) => h('div.zoom-bar', null,
  h('button.icon-only', { title: `${t('zoomOut')} (−)`, aria: t('zoomOut'), onclick: () => zoom.step(-1) }, icon('minus')), pill,
  h('button.icon-only', { title: `${t('zoomIn')} (+)`, aria: t('zoomIn'), onclick: () => zoom.step(1) }, icon('plus')));
