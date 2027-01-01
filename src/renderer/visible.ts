// What is shown when: a control appears where and when it means something. Rules only, so that they can be tested.
import type { Flow, FlowStep, PhotoLite } from '../shared/types.js';
import { hasExtraRaw } from './decision.js';
import type { FilterName } from './state.js';

const has = (flow: Flow | null, step: FlowStep) => flow?.[step] !== false;

/** Filters that make sense only for someone who does this step. */
const FILTER_STEPS: Partial<Record<FilterName, FlowStep>> = { kept: 'cull', rejected: 'cull', raw: 'cull', developed: 'develop', new: 'backup' };
const FILTER_ORDER: FilterName[] = ['kept', 'rejected', 'raw', 'developed', 'video', 'new'];

/**
 * A filter that would show everything or nothing is no choice. The one in use always stays, but for "not dropped", where
 * every view begins: as long as nothing is dropped it is the same as everything.
 * @param counts how many photos pass each filter
 */
export function shownFilters(counts: Record<FilterName, number>, active: FilterName, flow: Flow | null): FilterName[] {
  const useful = FILTER_ORDER.filter((name) => (name === active && !(name === 'kept' && counts.kept === counts.all))
    || (counts[name] > 0 && counts[name] < counts.all && (!FILTER_STEPS[name] || has(flow, FILTER_STEPS[name]))));
  return useful.length ? ['all', ...useful] : [];
}

export type BarAction = 'drop' | 'keepRaw' | 'pasteLocation' | 'drag' | 'finish' | 'develop';
export interface BarContent { /** In the order of the bar. */ actions: BarAction[]; /** The one filled button. */ primary: 'develop' | 'finish' | null }

/**
 * What the bar offers. Everything but `finish` is about photos, so in the overview it needs a selection; `finish` is about the
 * whole card and always there. The next step is filled and at the right end: the development of the chosen photos where the
 * camera can do that, else `finish`.
 * @param photos what the actions would be about: the selection, or the photo on the screen; none in the overview without a selection
 * @param keepsPlace offers what needs a RAW file for a photo without one too: while walking through the photos the buttons must not move
 * @param canDevelop whether this computer can develop; elsewhere the lab only explains that it needs a Mac
 * @param canPaste a location was copied that these photos do not have yet
 */
export function barContent(photos: Pick<PhotoLite, 'image' | 'raw'>[], flow: Flow | null, keepsPlace = false, canDevelop = true, canPaste = false): BarContent {
  const isAbout = photos.length > 0;
  const hasRaw = photos.some((p) => p.raw);
  const develop: BarAction | false = isAbout && has(flow, 'develop') && (keepsPlace || hasRaw) && 'develop';
  const finish: BarAction | false = has(flow, 'backup') && 'finish';
  const primary = develop && hasRaw && canDevelop ? develop : finish || null;
  const actions: (BarAction | false)[] = [
    isAbout && has(flow, 'cull') && 'drop',
    // The mark decides what is backed up. A photo that is only a RAW file is backed up anyway.
    isAbout && has(flow, 'cull') && has(flow, 'backup') && (keepsPlace || photos.some(hasExtraRaw)) && 'keepRaw',
    isAbout && canPaste && 'pasteLocation',
    isAbout && has(flow, 'share') && 'drag',
    ...(canDevelop ? [finish, develop] : [develop, finish]),
  ];
  return { actions: actions.filter(Boolean) as BarAction[], primary };
}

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
