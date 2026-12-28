// The dialog before anything is written into the camera: only the values that will change, before and after. What cannot be
// written is one line that opens. Then progress, the result, and the way back.
import { CAMERA_FIELDS, hasWrites, isIdle, MAX_SLOT_NAME, planWrite, type SlotField, type SlotPlan } from '../core/slots.mjs';
import type { CameraRead, CameraWriteError, CameraWritten, SlotContent } from '../shared/types.js';
import { h, openDialog, type Child } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { fieldName, fieldNames, fieldText } from './slot-text.js';

const { ft } = window;
const TAGS = { camera: 'camTagCamera', unproven: 'camTagUnproven', idle: 'camTagIdle', value: 'camTagBlocked' } as const;

export interface WriteOptions {
  title: string;
  /** What the camera holds, as last read. */
  read: CameraRead;
  slot: number;
  /** What the slot should hold. Several earlier states to choose from when it is put back, the newest first. */
  targets: { label: string; content: SlotContent }[];
  /** Settings of the look that a custom setting does not have. */
  left?: string[];
  /** Text for a problem. */
  explain: (error: CameraWriteError) => string;
}
export interface WriteResult { written?: CameraWritten; error?: CameraWriteError; /** The user wants the old state back. */ putBack?: boolean }

/** @returns `null` when nothing was sent */
export async function writeDialog({ title, read, slot, targets, left = [], explain }: WriteOptions): Promise<WriteResult | null> {
  const current = read.slots[slot - 1]!;
  let wanted = targets[0]!.content;
  let result: WriteResult | null = null;
  const sentence = h('p.dim');
  const body = h('div.sheet-body');
  const footer = h('footer');
  const heading = h('h2', null, title);
  const dialog: HTMLDialogElement = h('dialog.sheet.slot-write', null, h('header', null, heading, sentence), body, footer);
  const cancel = h('button', { onclick: () => dialog.close() }, t('cancel'));
  const write = h('button.primary', { onclick: send }, icon('camera'), t('camWrite', slot));
  const choice = targets.length > 1 && h('label.write-choice', null, t('camStateFrom'), h('select', { onchange: (e) => { wanted = targets[Number(e.target.value)]!.content; drawPlan(); } },
    targets.map(({ label }, i) => h('option', { value: i }, label))));

  const cell = (values: SlotContent['values'], field: SlotField) => [fieldText(field, values), isIdle(field, values) && h('span.dim', null, ` (${t('camNoEffect')})`)];
  const orNone = (name: string) => name || h('span.dim', null, t('camNoName'));
  const table = (rows: Child, head: Child = false) => h('table.write-table', null, head, h('tbody', null, rows));

  function sentenceOf(now: SlotPlan, isPartial: boolean) {
    if (now.refused) return t('camIsSelected', slot);
    if (hasWrites(now)) return t(isPartial ? 'camPartial' : 'camOnlyThese');
    return t(isPartial ? 'camWillWriteNothing' : 'camSame');
  }

  function drawPlan() {
    const now = planWrite(slot, current, wanted, read.proven, read.selected);
    const can = hasWrites(now);
    const changed = now.refused ? [] : now.rows.filter((r) => r.isChanged && !r.blocked);
    const blocked = now.refused ? [] : now.rows.filter((r) => r.isChanged && r.blocked);
    const isNameBlocked = !now.refused && Boolean(now.name.blocked);
    const count = blocked.length + Number(isNameBlocked) + (now.refused ? 0 : left.length);
    sentence.textContent = sentenceOf(now, count > 0);
    const nameRow = now.name.isChanged && !now.refused && !isNameBlocked && h('tr', null, h('th', { scope: 'row' }, t('camName')), h('td', null, orNone(current.name)), h('td.after', null, now.name.to));
    // Once names can be written, the proposed one can be changed.
    const nameInput = read.proven.name && !now.refused && h('label.write-choice', null, t('camName'), h('input', { type: 'text', value: wanted.name, maxLength: MAX_SLOT_NAME, onchange: (e) => { wanted = { ...wanted, name: e.target.value.trim() }; drawPlan(); } }));
    const own = h('p.dim', null, t('camOwn', fieldNames(CAMERA_FIELDS)));
    const reminder = (text: string) => h('p', null, text);
    body.replaceChildren(...[
      choice, nameInput,
      (changed.length > 0 || nameRow) && table([nameRow, changed.map((r) => h('tr', null, h('th', { scope: 'row' }, fieldName(r.field)), h('td', null, cell(current.values, r.field)), h('td.after', null, cell(wanted.values, r.field))))],
        h('thead', null, h('tr', null, h('th', null, t('camField')), h('th', null, t('camNow')), h('th', null, t('camAfter'))))),
      count > 0 && h('details', null, h('summary', null, icon('forward'), t('camNotWrittenCount', count)),
        table([isNameBlocked && h('tr', null, h('th', { scope: 'row' }, t('camName')), h('td', null, now.name.to), h('td.tag', null, t(TAGS[now.name.blocked!]))),
          blocked.map((r) => h('tr', null, h('th', { scope: 'row' }, fieldName(r.field)), h('td', null, cell(wanted.values, r.field)), h('td.tag', null, t(TAGS[r.blocked!])))),
          left.map((name) => h('tr', null, h('th', { scope: 'row' }, name), h('td'), h('td.tag', null, t('camTagLeft'))))]),
        (now.name.blocked === 'unproven' || blocked.some((r) => r.blocked === 'unproven')) && h('p.dim', null, t('camUnproven')), own),
      can && h('div.write-notes', null, count === 0 && own, reminder(t('camSnapshotNote')), reminder(t('camBefore')), reminder(t('camAutoUpdate')), !current.name && reminder(t('camNoNameNote'))),
    ].filter(Boolean) as HTMLElement[]);
    write.disabled = !can;
    footer.replaceChildren(h('span.space'), can ? cancel : h('button.primary', { onclick: () => dialog.close() }, t('done')), ...(can ? [write] : []));
  }

  async function send() {
    const request = { slot, expected: { name: current.name, values: current.values }, target: wanted };
    const bar = h('progress', { max: 1, value: 0 });
    const text = h('p', null, t('camStates').searching);
    dialog.classList.add('is-busy');
    sentence.textContent = t('camDoNotUnplug');
    body.replaceChildren(h('div.write-progress', null, bar, text));
    footer.replaceChildren();
    const off = ft.on('camera', ({ state, done, total }) => {
      if (state === 'idle') return;
      text.textContent = t('camStates')[state];
      if (state === 'writing' && total) bar.value = done / total;
    });
    const answer = await ft.cameraWrite(request).catch((error: Error): { error: CameraWriteError } => ({ error: { code: 'unknown', reason: error.message } }));
    off();
    dialog.classList.remove('is-busy');
    sentence.textContent = '';
    result = answer.error ? { error: answer.error } : { written: answer };
    if (answer.error) drawError(answer.error);
    else drawDone(answer);
  }

  const partName = (part: SlotField | 'name') => (part === 'name' ? t('camName') : fieldName(part));
  const partNames = (fields: SlotField[] = [], isNameWritten = false) => [isNameWritten && t('camName'), fieldNames(fields)].filter(Boolean).join(', ');
  const done = () => h('button.primary', { onclick: () => dialog.close() }, t('done'));
  const back = () => h('button', { onclick: () => { result!.putBack = true; dialog.close(); } }, icon('reset'), t('camPutBack'));

  function drawDone(answer: CameraWritten) {
    heading.textContent = t('camWritten', slot);
    body.replaceChildren(h('div.write-result', null, icon('done'), h('p', null, t('camWrittenText', partNames(answer.written, answer.isNameWritten)))));
    footer.replaceChildren(h('span.space'), back(), done());
  }

  function drawError(error: CameraWriteError) {
    const written = partNames(error.written, error.isNameWritten);
    heading.textContent = error.powerCycle ? t('restartTitle') : t('camNotWritten');
    body.replaceChildren(h('div.write-result.failed', null, icon('warn'), h('div', null,
      h('p', null, error.powerCycle ? t('camRestartText') : explain(error)),
      error.refused && h('p', null, t('camRefusedField', partName(error.refused))),
      error.uncertain && h('p', null, t('camUncertain', partName(error.uncertain))),
      h('p', null, written ? t('camWrittenBefore', written) : !error.uncertain && t('camWrittenNone')),
      error.restart && h('p', null, `${t('camRestartTitle')}. ${t('camRestartHint')}`),
      error.snapshot && h('p.dim', null, t('camSnapshotKept', slot)))));
    footer.replaceChildren(h('span.space'), written && !error.powerCycle && !error.restart && back() || '', done());
  }

  dialog.addEventListener('cancel', (event) => { if (dialog.classList.contains('is-busy')) event.preventDefault(); });
  drawPlan();
  const closed = openDialog(dialog);
  footer.querySelector<HTMLElement>('.primary')!.focus();
  await closed;
  return result;
}
