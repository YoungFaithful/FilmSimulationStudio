// The dialog before anything is written into the camera: every field before and after, what will really be written, and why the
// rest will not. Then progress, the result, and the way back.
import { CAMERA_FIELDS, hasWrites, isIdle, MAX_SLOT_NAME, planWrite, SLOT_FIELDS, type SlotField, type SlotPlan, type SlotRow } from '../core/slots.mjs';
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
  target: SlotContent;
  /** Settings of the look that a custom setting does not have. */
  left?: string[];
  /** Text for a problem. */
  explain: (error: CameraWriteError) => string;
}
export interface WriteResult { written?: CameraWritten; error?: CameraWriteError; /** The user wants the old state back. */ putBack?: boolean }

/** @returns `null` when nothing was sent */
export async function writeDialog({ title, read, slot, target, left = [], explain }: WriteOptions): Promise<WriteResult | null> {
  const current = read.slots[slot - 1]!;
  let wanted = target;
  let result: WriteResult | null = null;
  const plan = () => planWrite(slot, current, wanted, read.proven, read.selected);
  const body = h('div.sheet-body');
  const footer = h('footer');
  const heading = h('h2', null, title);
  const dialog: HTMLDialogElement = h('dialog.sheet.slot-write', null, h('header', null, heading), body, footer);
  const cancel = h('button', { onclick: () => dialog.close() }, t('cancel'));
  const write = h('button.primary', { onclick: send }, icon('camera'), t('camWrite', slot));

  const nameInput = h('input', { type: 'text', value: target.name, maxLength: MAX_SLOT_NAME, aria: t('camName'), oninput: () => {
    wanted = { ...target, name: nameInput.value.trim() };
    drawNotes(plan());
  } });
  const notes = h('div.write-notes');

  function drawNotes(now: SlotPlan) {
    const blocked = (why: SlotRow['blocked']) => now.rows.filter((r) => r.isChanged && r.blocked === why).map((r) => fieldName(r.field));
    const names = [now.name.isChanged && !now.name.blocked && t('camName'), ...now.writes.map(fieldName)].filter(Boolean).join(', ');
    const unproven = [now.name.blocked === 'unproven' && t('camName'), ...blocked('unproven')].filter(Boolean) as string[];
    const values = [now.name.blocked === 'value' && t('camName'), ...blocked('value')].filter(Boolean) as string[];
    const isAnyChanged = now.name.isChanged || now.rows.some((r) => r.isChanged);
    const line = (kind: '' | '.warning', text: string) => h(`p${kind}`, null, kind && icon('warn'), h('span', null, text));
    const can = hasWrites(now);
    notes.replaceChildren(...[
      now.refused ? line('.warning', t('camIsSelected', slot)) : h('p.will-write', null, can ? t('camWillWrite', names) : t(isAnyChanged ? 'camWillWriteNothing' : 'camSame')),
      unproven.length > 0 && line('.warning', t('camUnproven', unproven.join(', '))),
      values.length > 0 && line('.warning', t('camBlockedValue', values.join(', '))),
      blocked('idle').length > 0 && line('.warning', t('camBlockedIdle', blocked('idle').join(', '))),
      can && unproven.length + values.length > 0 && line('.warning', t('camPartial')),
      line('', t('camOwn', fieldNames(CAMERA_FIELDS))),
      left.length > 0 && line('', t('camLeft', left.join(', '))),
      !current.name && line('.warning', t('camNoNameNote')),
      can && line('', t('camSnapshotNote')),
      can && line('.warning', t('camBefore')),
      can && line('.warning', t('camAutoUpdate')),
    ].filter((child): child is HTMLParagraphElement => Boolean(child)));
    write.disabled = !can;
    nameRow.classList.toggle('changed', now.name.isChanged);
    nameRow.classList.toggle('blocked', Boolean(now.name.blocked));
    nameTag.textContent = now.name.blocked ? t(now.name.blocked === 'unproven' ? 'camTagUnproven' : 'camTagBlocked') : '';
  }

  const cell = (values: SlotContent['values'], field: SlotField) => [fieldText(field, values), isIdle(field, values) && h('span.dim', null, ` (${t('camNoEffect')})`)];
  const row = ({ field, isChanged, blocked }: SlotRow) => h(`tr${isChanged ? '.changed' : ''}${blocked ? '.blocked' : ''}`, null,
    h('th', { scope: 'row' }, fieldName(field)), h('td', null, cell(current.values, field)),
    h('td', null, h('span.after', null, cell(target.values, field)), blocked && h('span.tag', null, t(TAGS[blocked]))));
  const nameTag = h('span.tag');
  const canRename = read.proven.name;
  const nameRow = h('tr', null, h('th', { scope: 'row' }, t('camName')), h('td', null, current.name || h('span.dim', null, t('camNoName'))),
    h('td', null, canRename ? nameInput : h('span.after', null, target.name || h('span.dim', null, t('camNoName'))), nameTag));

  function drawPlan() {
    const now = plan();
    const table = (rows: Child, head = false) => h('table.write-table', null,
      head && h('thead', null, h('tr', null, h('th', null, t('camField')), h('th', null, t('camNow')), h('th', null, t('camAfter')))), h('tbody', null, rows));
    const changed = now.rows.filter((r) => r.isChanged);
    const same = now.rows.filter((r) => !r.isChanged);
    body.replaceChildren(notes, table([nameRow, changed.map(row)], true),
      h('details', null, h('summary', null, icon('forward'), t('camUnchanged', same.length)), table(same.map(row))));
    drawNotes(now);
    footer.replaceChildren(h('span.space'), cancel, write);
  }

  async function send() {
    const request = { slot, expected: { name: current.name, values: current.values }, target: wanted };
    const bar = h('progress', { max: 1, value: 0 });
    const text = h('p', null, t('camStates').searching);
    dialog.classList.add('is-busy');
    body.replaceChildren(h('div.write-progress', null, bar, text, h('p.dim', null, t('camDoNotUnplug'))));
    footer.replaceChildren();
    const off = ft.on('camera', ({ state, done, total }) => {
      if (state === 'idle') return;
      text.textContent = t('camStates')[state];
      if (state === 'writing' && total) bar.value = done / total;
    });
    const answer = await ft.cameraWrite(request).catch((error: Error): { error: CameraWriteError } => ({ error: { code: 'unknown', reason: error.message } }));
    off();
    dialog.classList.remove('is-busy');
    result = answer.error ? { error: answer.error } : { written: answer };
    if (answer.error) drawError(answer.error);
    else drawDone(answer);
  }

  const partName = (part: SlotField | 'name') => (part === 'name' ? t('camName') : fieldName(part));
  const partNames = (fields: SlotField[] = [], isNameWritten = false) => [isNameWritten && t('camName'), fieldNames(fields)].filter(Boolean).join(', ');
  const done = (kind: '' | '.primary' = '.primary') => h(`button${kind}`, { onclick: () => dialog.close() }, t('done'));
  const back = () => h('button', { onclick: () => { result!.putBack = true; dialog.close(); } }, icon('reset'), t('camPutBackNow'));

  function drawDone(answer: CameraWritten) {
    heading.textContent = t('camWritten', slot);
    body.replaceChildren(h('div.write-result', null, icon('done'), h('div', null, h('p', null, t('camWrittenText', partNames(answer.written, answer.isNameWritten))))));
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
      error.snapshot && h('p.dim', null, t('camSnapshotKept')))));
    footer.replaceChildren(h('span.space'), written && !error.powerCycle && !error.restart && back() || '', done());
  }

  dialog.addEventListener('cancel', (event) => { if (dialog.classList.contains('is-busy')) event.preventDefault(); });
  drawPlan();
  const closed = openDialog(dialog);
  (write.disabled ? cancel : write).focus();
  await closed;
  return result;
}

/** All 23 values of one slot. */
export function valuesDialog(title: string, content: SlotContent) {
  const dialog: HTMLDialogElement = h('dialog.sheet.slot-values', { onclick: (event) => { if (event.target === dialog) dialog.close(); } }, h('header', null, h('h2', null, title)),
    h('div.sheet-body', null, h('dl', null, SLOT_FIELDS.map((field) => [h('dt', null, fieldName(field)), h('dd', null, fieldText(field, content.values), isIdle(field, content.values) && h('span.dim', null, ` (${t('camNoEffect')})`))]))),
    h('footer', null, h('button.primary', { onclick: () => dialog.close() }, t('done'))));
  return openDialog(dialog);
}
