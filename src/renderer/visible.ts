// What is shown when: a control appears where and when it means something. Rules only, so that they can be tested.
import type { Flow, FlowStep, Mark, PhotoLite } from '../shared/types.js';
import type { FilterName } from './state.js';

const has = (flow: Flow | null, step: FlowStep) => flow?.[step] !== false;

/** Filters that make sense only for someone who does this step. */
const FILTER_STEPS: Partial<Record<FilterName, FlowStep>> = { open: 'cull', rejected: 'cull', raw: 'cull', developed: 'develop', new: 'backup' };
const FILTER_ORDER: FilterName[] = ['open', 'rejected', 'raw', 'developed', 'video', 'new'];

/**
 * A filter that would show everything or nothing is no choice. The one in use always stays.
 * @param counts how many photos pass each filter
 */
export function shownFilters(counts: Record<FilterName, number>, active: FilterName, flow: Flow | null): FilterName[] {
  const useful = FILTER_ORDER.filter((name) => name === active
    || (counts[name] > 0 && counts[name] < counts.all && (!FILTER_STEPS[name] || has(flow, FILTER_STEPS[name]))));
  return useful.length ? ['all', ...useful] : [];
}

export type BarAction = 'decide' | 'takeRaw' | 'drag' | 'finish' | 'develop';
export interface BarContent { actions: BarAction[]; /** The one filled button. */ primary: 'develop' | 'finish' | null }

/**
 * What the bar offers. Everything but `finish` is about photos, so in the overview it needs a selection; `finish` is about the
 * whole card and only steps aside for the development of the chosen photos.
 * @param photos what the actions would be about: the selection, or the photo on the screen; none in the overview without a selection
 */
export function barContent(photos: Pick<PhotoLite, 'image' | 'raw'>[], flow: Flow | null): BarContent {
  const isAbout = photos.length > 0;
  const primary = isAbout && has(flow, 'develop') && photos.some((p) => p.raw) ? 'develop' : has(flow, 'backup') ? 'finish' : null;
  const actions: (BarAction | false | null)[] = [
    isAbout && has(flow, 'cull') && 'decide',
    // The mark decides what is backed up. A photo that is only a RAW file is backed up anyway.
    isAbout && has(flow, 'cull') && has(flow, 'backup') && photos.some((p) => p.raw && p.image) && 'takeRaw',
    isAbout && has(flow, 'share') && 'drag',
    primary,
  ];
  return { actions: actions.filter(Boolean) as BarAction[], primary };
}

/** Whether all of them have this mark, so that its button is pressed. */
export const allMarked = (marks: Mark[], name: 'keep' | 'reject' | 'raw') => marks.length > 0 && marks.every((mark) => mark[name]);

export type RawNote = 'only' | 'without' | 'with' | null;
/** File types are worth a word only where a photo differs from the others. @param isUsual whether most photos have a RAW file */
export function rawNote(photo: Pick<PhotoLite, 'image' | 'raw' | 'video'>, isUsual: boolean): RawNote {
  if (photo.video) return null;
  if (photo.raw && !photo.image) return 'only';
  if (photo.raw === isUsual) return null;
  return photo.raw ? 'with' : 'without';
}
export function rawIsUsual(photos: Pick<PhotoLite, 'raw' | 'video'>[]) {
  const pictures = photos.filter((p) => !p.video);
  return pictures.filter((p) => p.raw).length * 2 >= pictures.length;
}
