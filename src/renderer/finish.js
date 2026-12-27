// The "Finish…" dialog: summary, progress and result. Nothing is copied or deleted before it is confirmed here
// (and, for deletions, once more in the system dialog shown by the main process).
import { h, icon } from './dom.js';
import { formatBytes } from './format.js';
import { problemText, t } from './i18n.js';
import { markOf, state } from './state.js';

const dialog = h('dialog.sheet.finish');
let options = {};
let summary = null;
let request = 0;
let busy = false;
let goButton = null;
let onFinished = () => {};

function blockEscape(event) {
  if (busy && event.key === 'Escape') event.preventDefault();
}

/** @param {(outcome: { ejected: boolean }) => void} finished called after a run once the result is closed */
export function initFinish(finished) {
  onFinished = finished;
  document.body.append(dialog);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!busy) dialog.querySelector('footer .primary').click();
  });
  dialog.addEventListener('close', () => document.removeEventListener('keydown', blockEscape, true));
}

export function openFinish() {
  if (!state.source || !state.photos.length || dialog.open) return;
  options = {
    backup: true, upload: true, edit: true, backupVideos: true, uploadVideos: true, uploadAsHeic: true, keepRejects: true,
    ...state.settings.finishOptions,
    // What gets deleted is decided anew every time and never remembered.
    del: state.photos.some((p) => markOf(p).reject),
    delUnmarkedRaw: false,
  };
  summary = null;
  renderSummary();
  document.addEventListener('keydown', blockEscape, true);
  dialog.showModal();
  dialog.querySelector('footer .primary').focus(); // showModal() would pick the first checkbox
  refresh();
}

async function refresh(note = '') {
  const own = ++request;
  dialog.classList.add('calculating');
  goButton.disabled = true;
  let next = null;
  let failed = false;
  try {
    next = await window.ft.previewPlan(options);
  } catch {
    failed = true;
  }
  if (own !== request) return;
  dialog.classList.remove('calculating');
  summary = next;
  renderSummary(failed ? t('planFailed') : note);
}

function setOption(name, value) {
  options = { ...options, [name]: value };
  if (name !== 'del' && name !== 'delUnmarkedRaw') {
    const { del, delUnmarkedRaw, ...remembered } = options;
    state.settings.finishOptions = remembered;
    window.ft.setSettings({ finishOptions: remembered });
  }
  refresh();
}

function check(name, label, className = '') {
  const input = h('input', { type: 'checkbox', checked: Boolean(options[name]), onchange: (e) => setOption(name, e.target.checked) });
  input.dataset.option = name;
  return h(`label.check${className}`, null, input, h('span', null, label));
}

const counts = (s) => [
  s.images && `${s.images} ${imageWord()}`,
  s.raws && `${s.raws} RAF`,
  s.videos && t('videoCount', s.videos),
].filter(Boolean).join(' · ');

/** HIF, JPEG or both, depending on what the source contains. */
function imageWord() {
  const types = new Set(state.photos.map((p) => p.image).filter(Boolean));
  const jpeg = types.has('JPG') || types.has('JPEG');
  const heif = [...types].find((ext) => ext !== 'JPG' && ext !== 'JPEG');
  return [heif, jpeg && 'JPEG'].filter(Boolean).join('/');
}

function folderRow(setting, info) {
  return h('div.folder', null,
    h('span.path', { title: info?.dir || state.settings[setting] || '' }, shortPath(info?.dir || state.settings[setting])),
    info && Number.isFinite(info.freeBytes) && h('span.free', null, t('free', formatBytes(info.freeBytes))),
    h('button.link', { onclick: () => changeFolder(setting) }, t('change')));
}

/** Shows the end of long paths, which is the part that differs. */
export function shortPath(path = '') {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 4 ? `…/${parts.slice(-3).join('/')}` : path;
}

export async function changeFolder(setting) {
  const chosen = await window.ft.chooseFolder(t('chooseDirTitle', t(setting)), state.settings[setting]);
  if (!chosen) return false;
  Object.assign(state.settings, await window.ft.setSettings({ [setting]: chosen }));
  if (dialog.open) refresh();
  return true;
}

function copyStep(name, title, setting, extras = []) {
  const info = options[name] ? summary?.[name] : null;
  return h(`section.step${options[name] ? '' : '.off'}`, null,
    h('div.step-head', null,
      check(name, title, '.step-check'),
      info && h('div.step-numbers', null,
        info.files ? h('strong', null, `${counts(info)} · ${formatBytes(info.bytes)}`) : h('span.dim', null, t('nothingToCopy')),
        info.skipped > 0 && h('span.dim', null, t('skipped', info.skipped)))),
    options[name] && h('div.step-body', null,
      folderRow(setting, info),
      extras));
}

function deleteStep() {
  const del = summary?.del;
  const rejects = summary?.rejects;
  return h(`section.step.delete${options.del ? '' : '.off'}`, null,
    h('div.step-head', null,
      check('del', t('stepDelete'), '.step-check'),
      options.del && del && h('div.step-numbers', null,
        del.files ? h('strong', null, t('delSummary', del.files, del.photos, formatBytes(del.bytes))) : h('span.dim', null, t('delNothing')))),
    options.del && h('div.step-body', null,
      check('keepRejects', t('keepRejects')),
      options.keepRejects && del?.files > 0 && folderRow('rejectsDir', rejects),
      check('delUnmarkedRaw', t('delUnmarkedRaw')),
      h('p.note', null, t('delNote'))));
}

function renderSummary(note = '') {
  const focused = document.activeElement?.dataset?.option;
  const jobs = summary ? ['backup', 'upload', 'edit', 'rejects'].reduce((n, k) => n + (summary[k]?.files || 0), 0) : 0;
  const deletes = (options.del && summary?.del?.files) || 0;
  const hasVideo = state.photos.some((p) => p.video);
  const cancel = h('button.primary', { onclick: () => dialog.close() }, t('cancel'));
  const label = deletes ? t(jobs ? 'goCopyDelete' : 'goDelete') : t('goCopy');
  goButton = h(`button${deletes ? '.danger' : ''}`, { onclick: run, disabled: !summary || summary.blocked || (!jobs && !deletes) }, label);
  dialog.replaceChildren(
    h('header', null, h('h2', null, t('finishTitle')), h('p.dim', null, t('finishLead', state.source.name), ' · ', t('photos', state.photos.length))),
    h('div.sheet-body', null,
      note && h('p.warning', null, icon('warn'), note),
      summary?.shifted?.photos > 0 && h('p.shift-line', null, icon('clock'), t('shiftSummary', summary.shifted.photos)),
      summary?.shifted?.outdated > 0 && h('p.shift-line', null, icon('clock'), t('shiftOutdated', summary.shifted.outdated)),
      copyStep('backup', t('stepBackup'), 'backupDir', [hasVideo && check('backupVideos', t('includeVideos'))]),
      copyStep('upload', t('stepUpload'), 'uploadDir', [hasVideo && check('uploadVideos', t('includeVideos')), check('uploadAsHeic', t('asHeic'))]),
      copyStep('edit', t('stepEdit'), 'editDir'),
      deleteStep(),
      (summary?.warnings || []).map((w) => h('p.warning', null, icon('warn'), problemText(w)))),
    h('footer', null, h('p.note', null, summary ? t('hiddenNote') : note ? '' : t('calculating')), goButton, cancel));
  const again = focused && dialog.querySelector(`[data-option="${focused}"]`);
  (again || cancel).focus();
}

async function run() {
  busy = true;
  request++;
  dialog.querySelectorAll('button, input').forEach((el) => (el.disabled = true));
  let outcome;
  let error = null;
  const stop = window.ft.on('progress', (progress) => renderProgress(progress));
  try {
    outcome = await window.ft.runPlan(options);
  } catch (e) {
    error = e;
  }
  stop();
  busy = false;
  cancelling = false;
  progressView = null;
  if (outcome?.status === 'cancelled') return renderSummary();
  if (outcome?.status === 'changed') return refresh(t('planChanged'));
  renderResult(outcome?.result, error, outcome?.saveError);
}

let progressView = null;
let cancelling = false;

function renderProgress(p) {
  if (!progressView) {
    const bar = h('progress', { max: 1, value: 0 });
    const heading = h('h2');
    const detail = h('p.dim');
    const file = h('p.file');
    const cancel = h('button', {
      onclick: () => {
        cancelling = true;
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

function renderResult(result, error, saveError) {
  const failed = result?.failed || [];
  const notDeleted = result?.deleteSkipped || [];
  const wantedDelete = Boolean(options.del && summary?.del?.files);
  const heading = result?.aborted ? 'resultAborted' : error || saveError || failed.length || notDeleted.length ? 'resultFailed' : 'resultOk';
  const count = (value) => (Array.isArray(value) ? value.length : value || 0);
  const lines = [];
  if (error) lines.push(h('p.warning', null, icon('warn'), error.message || t('unknownError')));
  if (saveError) lines.push(h('p.warning', null, icon('warn'), t('saveFailed', saveError)));
  if (result) {
    lines.push(h('p.result-line', null, icon('keep'), t('resCopied', count(result.copied))));
    if (count(result.skipped)) lines.push(h('p.result-line.dim', null, t('resSkipped', count(result.skipped))));
    if (count(result.deleted)) lines.push(h('p.result-line', null, icon('reject'), t('resDeleted', count(result.deleted))));
    if (failed.length) lines.push(problemList(t('resFailed', failed.length), failed.map((f) => [f.path, f.error])));
    if (notDeleted.length) lines.push(problemList(t('resDeleteSkipped', notDeleted.length), notDeleted.map((f) => [f.path, f.reason])));
    if (result.aborted) lines.push(h('p.note', null, t('resNotDeletedAborted')));
    else if (wantedDelete && failed.length) lines.push(h('p.note', null, t('resNotDeleted')));
  }
  let ejected = false;
  const status = h('p.note');
  const close = () => {
    dialog.close();
    onFinished({ ejected });
  };
  const action = (label, fn) => h('button', { onclick: fn }, label);
  const eject = action(t('eject'), async () => {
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
  const uploaded = options.upload && summary?.upload?.files + summary?.upload?.skipped > 0;
  const done = h('button.primary', { onclick: close }, t('done'));
  dialog.replaceChildren(
    h('header', null, h('h2', null, t(heading))),
    h('div.sheet-body', null, lines, uploaded && h('p.note', null, t('uploadHint')),
      h('div.actions', null,
        uploaded && action(t('showUpload'), () => window.ft.reveal('upload')),
        uploaded && action(t('openGoogle'), () => window.ft.openGooglePhotos()),
        options.edit && summary?.edit?.files > 0 && state.env.rawStudio && action(t('openStudio'), () => window.ft.openRawStudio()),
        state.source.card && eject)),
    h('footer', null, status, done));
  done.focus();
}

function problemList(title, rows) {
  return h('details.problems', { open: rows.length <= 5 },
    h('summary', null, icon('warn'), title),
    h('ul', null, rows.slice(0, 200).map(([path, why]) => h('li', null, h('span', null, String(path).split(/[\\/]/).pop()), h('span.dim', null, problemText(why))))));
}
