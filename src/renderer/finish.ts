// The "Finish…" dialog: summary, progress and result. Nothing is copied or deleted before it is confirmed here
// (and, for deletions, once more in the system dialog shown by the main process).
import type { DestSummary, FolderSetting, PlanOptionName, PlanOptions, PlanPreview, Progress, RunOutcome, RunResult } from '../shared/types.js';
import { decisionOf, hasExtraRaw, type Decision } from './decision.js';
import { h, type Child } from './dom.js';
import { formatBytes } from './format.js';
import { problemText, t } from './i18n.js';
import { icon } from './icons.js';
import { hasStep, markOf, state } from './state.js';

const dialog = h('dialog.sheet.finish');
let options: PlanOptions = {};
let summary: PlanPreview | null = null;
let request = 0;
let busy = false;
let goButton: HTMLButtonElement | null = null;
let onFinished: (outcome: { ejected: boolean }) => void = () => {};

/** @param finished called after a run once the result is closed */
export function initFinish(finished: typeof onFinished) {
  onFinished = finished;
  document.body.append(dialog);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!busy) dialog.querySelector<HTMLElement>('footer .primary')!.click();
  });
  document.addEventListener('keydown', (event) => {
    if (busy && event.key === 'Escape') event.preventDefault();
  }, true);
}

/** Someone who does not want to share is not shown the folder for the upload, and nothing is copied there. */
const hidden = () => (hasUpload ? {} : { upload: false });
let hasUpload = true;

/** @param withUpload shows that part in any case */
export function openFinish({ withUpload = false } = {}) {
  if (!state.source || !state.photos.length || dialog.open) return;
  hasUpload = withUpload || hasStep('share');
  options = {
    backup: true, upload: true, backupVideos: true, uploadVideos: true, uploadAsHeic: true, keepRejects: true,
    ...state.settings.finishOptions,
    // What gets deleted is decided anew every time and never remembered.
    del: state.photos.some((p) => decisionOf(markOf(p)) === 'dropped'),
    delUnmarkedRaw: false,
    refreshUploads: false,
    ...hidden(),
    ...(withUpload && { upload: true }),
  };
  summary = null;
  renderSummary();
  dialog.showModal();
  dialog.querySelector<HTMLElement>('footer .primary')!.focus(); // showModal() would pick the first checkbox
  refresh();
}

async function refresh(note = '') {
  const own = ++request;
  dialog.classList.add('calculating');
  goButton!.disabled = true;
  const next = await window.ft.previewPlan(options).catch(() => null);
  if (own !== request) return;
  dialog.classList.remove('calculating');
  summary = next;
  renderSummary(next ? note : t('planFailed'));
}

function setOption(name: PlanOptionName, value: boolean) {
  options = { ...options, [name]: value };
  if (name !== 'del' && name !== 'delUnmarkedRaw' && name !== 'refreshUploads') {
    const { del, delUnmarkedRaw, refreshUploads, ...chosen } = options;
    const remembered = { ...chosen, ...(!hasStep('share') && { upload: state.settings.finishOptions?.upload !== false }) };
    state.settings.finishOptions = remembered;
    window.ft.setSettings({ finishOptions: remembered });
  }
  refresh();
}

function check(name: PlanOptionName, label: string, className: '' | `.${string}` = '', hint = '') {
  const input = h('input', { type: 'checkbox', checked: Boolean(options[name]), onchange: (e) => setOption(name, e.target.checked) });
  input.dataset.option = name;
  return h(`label.check${className}`, { title: hint }, input, h('span', null, label));
}

const counts = (s: DestSummary) => [
  s.images && `${s.images} ${imageWord()}`,
  s.raws && `${s.raws} RAF`,
  s.videos && t('videoCount', s.videos),
].filter(Boolean).join(' · ');

/** HIF, JPEG or both, depending on what the source contains. */
function imageWord() {
  const types = new Set(state.photos.flatMap((p) => [p.image, ...p.versions.filter((v) => v.place === 'original').map((v) => v.name.split('.').pop()!.toUpperCase())]).filter(Boolean));
  const jpeg = types.has('JPG') || types.has('JPEG');
  const heif = [...types].find((ext) => ext !== 'JPG' && ext !== 'JPEG');
  return [heif, jpeg && 'JPEG'].filter(Boolean).join('/');
}

const warning = (text: string) => h('p.warning', null, icon('warn'), text);

function folderRow(setting: FolderSetting, info?: DestSummary) {
  const path = info?.dir || state.settings[setting];
  return h('div.folder', null,
    // Free space is worth a line only when there is too little; the warning below says so.
    h('span.path', { title: [path, info && Number.isFinite(info.freeBytes) && t('free', formatBytes(info.freeBytes!))].filter(Boolean).join('\n') }, shortPath(path)),
    h('button.link', { onclick: () => changeFolder(setting) }, t('change')));
}

/** Shows the end of long paths, which is the part that differs. */
export function shortPath(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 4 ? `…/${parts.slice(-3).join('/')}` : path;
}

export async function changeFolder(setting: FolderSetting) {
  const chosen = await window.ft.chooseFolder(t('chooseDirTitle', t(setting)), state.settings[setting]);
  if (!chosen) return false;
  Object.assign(state.settings, await window.ft.setSettings({ [setting]: chosen }));
  if (dialog.open) refresh();
  return true;
}

/** One part of the run with its switch; numbers and body are only shown while it is on. */
function step(name: PlanOptionName, title: string, className: '' | `.${string}`, numbers: Child, body: Child) {
  const on = options[name];
  return h(`section.step${className}${on ? '' : '.off'}`, null,
    h('div.step-head', null, check(name, title, '.step-check'), on && numbers && h('div.step-numbers', null, numbers)),
    on && h('div.step-body', null, body));
}

function copyStep(name: 'backup' | 'upload', title: string, setting: FolderSetting, extras: Child[] = []) {
  const info = summary?.[name];
  return step(name, title, '', info && [
    info.files ? h('strong', null, `${counts(info)} · ${formatBytes(info.bytes)}`) : h('span.dim', null, t('nothingToCopy')),
    info.skipped > 0 && h('span.dim', null, t('skipped', info.skipped)),
  ], [folderRow(setting, info), extras]);
}

/** Photos with a picture and a RAW file that have this decision. */
const withDecision = (decision: Decision) => state.photos.filter((p) => hasExtraRaw(p) && decisionOf(markOf(p)) === decision).length;
/** Their RAW files are not copied: worth saying before somebody formats the card. */
const rawsLeft = () => withDecision(null);

function deleteStep() {
  const del = summary?.del;
  return step('del', t('stepDelete'), '.delete',
    del && (del.files ? h('strong', null, t('delSummary', del.files, del.photos, formatBytes(del.bytes))) : h('span.dim', null, t('delNothing'))),
    [
      check('keepRejects', t('keepRejects')),
      !options.keepRejects && summary?.keptDeveloped! > 0 && h('p.note', null, t('keptDeveloped', summary!.keptDeveloped)),
      (options.keepRejects || summary?.keptDeveloped! > 0) && del?.files! > 0 && folderRow('rejectsDir', summary!.rejects),
      state.photos.some(hasExtraRaw) && check('delUnmarkedRaw', t('delUnmarkedRaw')),
      options.delUnmarkedRaw && summary && h('p.raw-rule', null, t('rawRule', summary.unmarkedRaws, withDecision('raw'))),
      h('p.note', null, t('delNote')),
    ]);
}

function renderSummary(note = '') {
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.option;
  const jobs = summary ? (['backup', 'upload', 'rejects'] as const).reduce((n, k) => n + (summary![k].files), 0) : 0;
  const deletes = (options.del && summary?.del.files) || 0;
  const hasVideo = state.photos.some((p) => p.video);
  const cancel = h('button.primary', { onclick: () => dialog.close() }, t('cancel'));
  const label = deletes ? t(jobs ? 'goCopyDelete' : 'goDelete') : t('goCopy');
  goButton = h(`button${deletes ? '.danger' : ''}`, { onclick: run, disabled: !summary || summary.blocked || (!jobs && !deletes) }, label);
  dialog.replaceChildren(
    h('header', null, h('h2', null, t('finishTitle')), h('p.dim', null, t('finishLead', state.source!.name), ' · ', t('photos', state.photos.length))),
    h('div.sheet-body', null,
      note && warning(note),
      summary?.shifted.photos! > 0 && h('p.shift-line', null, icon('clock'), t('shiftSummary', summary!.shifted.photos)),
      summary?.shifted.outdated! > 0 && h('p.shift-line', null, icon('clock'), t('shiftOutdated', summary!.shifted.outdated)),
      summary?.located.photos! > 0 && h('p.shift-line', null, icon('pin'), t('locationSummary', summary!.located.photos)),
      summary?.located.outdated! > 0 && h('p.shift-line', null, icon('pin'), t('locationOutdated', summary!.located.outdated)),
      summary?.located.lost! > 0 && h('p.shift-line', null, icon('warn'), t('locationLost', summary!.located.lost)),
      summary?.located.left! > 0 && h('p.shift-line', null, icon('warn'), t('locationLeft', summary!.located.left)),
      copyStep('backup', t('stepBackup'), 'backupDir', [hasVideo && check('backupVideos', t('includeVideos')), rawsLeft() > 0 && h('p.note', null, t('rawsNotCopied', rawsLeft()))]),
      hasUpload && copyStep('upload', t('stepUpload'), 'uploadDir', [hasVideo && check('uploadVideos', t('includeVideos')), check('uploadAsHeic', t('asHeic'), '', t('asHeicHint')), check('uploadWithoutLocation', t('uploadWithoutLocation')), h('p.note', null, t('videoTracks')),
        summary?.located.refreshable! > 0 && check('refreshUploads', t('refreshUploads', summary!.located.refreshable), '', t('refreshUploadsHint'))]),
      deleteStep(),
      summary?.warnings.map((w) => warning(problemText(w)))),
    h('footer', null, h('p.note', null, summary ? (state.view.length < state.photos.length ? t('hiddenNote') : '') : note ? '' : t('calculating')), goButton, cancel));
  const again = focused && dialog.querySelector<HTMLElement>(`[data-option="${focused}"]`);
  (again || cancel).focus();
}

/** What the main process answered, or that the call failed. */
type Outcome = RunOutcome & { error?: never } | { error: Error; status?: never };

async function run() {
  busy = true;
  request++;
  dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach((el) => (el.disabled = true));
  const stop = window.ft.on('progress', renderProgress);
  const outcome: Outcome = await window.ft.runPlan(options).catch((error: Error) => ({ error }));
  stop();
  busy = false;
  progressView = null;
  if (outcome.status === 'cancelled') return renderSummary();
  if (outcome.status === 'changed') return refresh(t('planChanged'));
  renderResult(outcome);
}

let progressView: { bar: HTMLProgressElement; heading: HTMLElement; detail: HTMLElement; file: HTMLElement } | null = null;

function renderProgress(p: Progress) {
  if (!progressView) {
    const bar = h('progress', { max: 1, value: 0 });
    const heading = h('h2');
    const detail = h('p.dim');
    const file = h('p.file');
    const cancel: HTMLButtonElement = h('button', {
      onclick: () => {
        cancel.disabled = true;
        cancel.textContent = t('cancelling');
        window.ft.cancelRun();
      },
    }, t('cancel'));
    progressView = { bar, heading, detail, file };
    dialog.replaceChildren(h('header', null, heading), h('div.sheet-body.running', null, bar, detail, file),
      h('footer', null, h('p.note', null, t('runningNote')), cancel));
  }
  const deleting = p.phase === 'delete';
  progressView.heading.textContent = t(deleting ? 'runningDelete' : 'running');
  progressView.bar.value = p.bytesTotal ? p.bytesDone / p.bytesTotal : p.filesTotal ? p.filesDone / p.filesTotal : 0;
  progressView.detail.textContent = [
    p.filesTotal ? t('progress', p.filesDone, p.filesTotal) : '',
    p.bytesTotal && !deleting ? t('progress', formatBytes(p.bytesDone), formatBytes(p.bytesTotal)) : '',
  ].filter(Boolean).join(' · ');
  progressView.file.textContent = p.file || '';
}

function renderResult({ result, error, saveError }: { result?: RunResult; error?: Error; saveError?: string | undefined }) {
  const failed = result?.failed || [];
  const notDeleted = result?.deleteSkipped || [];
  const wantedDelete = options.del && summary!.del.files > 0;
  const heading = result?.aborted ? 'resultAborted' : error || saveError || failed.length || notDeleted.length ? 'resultFailed' : 'resultOk';
  const whyKept = result?.aborted ? 'resNotDeletedAborted' : wantedDelete && failed.length > 0 && 'resNotDeleted';
  const lines = [
    error && warning(error.message || t('unknownError')),
    saveError && warning(t('saveFailed', saveError)),
    result && h('p.result-line', null, icon('done'), t('resCopied', result.copied)),
    result?.skipped! > 0 && h('p.result-line.dim', null, t('resSkipped', result!.skipped)),
    result?.deleted! > 0 && h('p.result-line', null, icon('trash'), t('resDeleted', result!.deleted)),
    failed.length > 0 && problemList(t('resFailed', failed.length), failed.map((f) => [f.path, f.error])),
    notDeleted.length > 0 && problemList(t('resDeleteSkipped', notDeleted.length), notDeleted.map((f) => [f.path, f.reason])),
    whyKept && h('p.note', null, t(whyKept)),
  ];
  let ejected = false;
  const status = h('p.note');
  const close = () => {
    dialog.close();
    onFinished({ ejected });
  };
  const action = (label: string, fn: () => unknown) => h('button', { onclick: fn }, label);
  const eject: HTMLButtonElement = action(t('eject'), async () => {
    eject.disabled = true;
    try {
      await window.ft.eject();
      ejected = true;
      status.textContent = t('ejected');
    } catch {
      eject.disabled = false;
      status.textContent = t('ejectFailed');
    }
  });
  const uploaded = options.upload && summary!.upload.files + summary!.upload.skipped > 0;
  const done = h('button.primary', { onclick: close }, t('done'));
  dialog.replaceChildren(
    h('header', null, h('h2', null, t(heading))),
    h('div.sheet-body', null, lines, uploaded && h('p.note', null, t('uploadHint')),
      h('div.actions', null,
        uploaded && action(t('showUpload'), () => window.ft.reveal('upload')),
        uploaded && action(t('openGoogle'), () => window.ft.openGooglePhotos()),
        state.source!.card && eject)),
    h('footer', null, status, done));
  done.focus();
}

function problemList(title: string, rows: [path: string, why: string][]) {
  return h('details.problems', { open: rows.length <= 5 },
    h('summary', null, icon('warn'), title),
    h('ul', null, rows.slice(0, 200).map(([path, why]) => h('li', null, h('span', null, String(path).split(/[\\/]/).pop()), h('span.dim', null, problemText(why))))));
}
