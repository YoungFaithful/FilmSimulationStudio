'use strict';

const { app, Menu } = require('electron');

const SEPARATOR = '-';
/**
 * Everything the menu bar and the context menus offer. A command is carried out by the page (src/renderer/commands.js),
 * which also says which commands are possible right now. `accelerator` works from the menu; `key` is a single key that
 * the page handles itself, so it is only written behind the name.
 */
const COMMANDS = {
  open: { accelerator: 'CmdOrCtrl+O' },
  changeSource: {},
  importLooks: {},
  exportLooks: {},
  folders: {},
  settings: { accelerator: 'CmdOrCtrl+,' },
  flow: {},
  finish: { accelerator: 'CmdOrCtrl+Return' },
  undo: { accelerator: 'CmdOrCtrl+Z' },
  redo: { accelerator: 'CmdOrCtrl+Shift+Z' },
  selectAll: { accelerator: 'CmdOrCtrl+A' },
  selectNone: { accelerator: 'CmdOrCtrl+Shift+A' },
  toggleSelect: { key: 'S' },
  copyLook: { accelerator: 'CmdOrCtrl+Shift+C' },
  pasteLook: { accelerator: 'CmdOrCtrl+Shift+V' },
  saveLook: { accelerator: 'CmdOrCtrl+S' },
  resetLook: { accelerator: 'CmdOrCtrl+Alt+R' },
  keep: { key: 'P' },
  reject: { key: 'X' },
  clearMarks: { key: 'U' },
  takeRaw: { key: 'F' },
  develop: { key: 'D' },
  developPhoto: { accelerator: 'CmdOrCtrl+E' },
  developSelection: { accelerator: 'CmdOrCtrl+Shift+E' },
  shift: { key: 'T' },
  reveal: { accelerator: 'CmdOrCtrl+Shift+R' },
  areaSelect: { accelerator: 'CmdOrCtrl+1', checkbox: true },
  areaLab: { accelerator: 'CmdOrCtrl+2', checkbox: true },
  grid: { key: 'Esc' },
  single: { key: '↩' },
  info: { key: 'I', checkbox: true },
  recipes: { key: 'R', checkbox: true },
  library: { key: 'L' },
  previous: { key: '←' },
  next: { key: '→' },
  newest: { key: '↖' },
  oldest: { key: '↘' },
  zoomIn: { accelerator: 'CmdOrCtrl+Plus' },
  zoomOut: { accelerator: 'CmdOrCtrl+-' },
  zoomFit: { accelerator: 'CmdOrCtrl+0' },
  zoomFull: { key: 'Z' },
  before: { key: 'B', checkbox: true },
  tour: {},
  help: { key: '?' },
  safety: {},
  projectPage: {},
};

const isCommand = (name) => Object.hasOwn(COMMANDS, name);

function createMenus({ window, strings, send }) {
  let state = { enabled: new Set(), checked: new Set() };
  let bar = null;

  function item(name, popup = false) {
    if (name === SEPARATOR) return { type: 'separator' };
    const { accelerator, key, checkbox } = COMMANDS[name];
    const label = strings.commands[name];
    return {
      id: name, accelerator, label: key ? `${label}  (${key})` : label, type: checkbox ? 'checkbox' : 'normal',
      enabled: state.enabled.has(name), checked: Boolean(checkbox) && state.checked.has(name),
      click: () => send('command', { name, popup }),
    };
  }
  const items = (...names) => names.map((name) => item(name));

  function build() {
    bar = Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      {
        label: strings.file,
        submenu: [
          ...items('open', 'changeSource', '-', 'finish', '-', 'importLooks', 'exportLooks', '-', 'folders', 'flow', 'settings', '-'),
          { role: process.platform === 'darwin' ? 'close' : 'quit' },
        ],
      },
      {
        label: strings.edit,
        submenu: [
          ...items('undo', 'redo', '-'), { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
          ...items('-', 'selectAll', 'selectNone', 'toggleSelect', '-', 'copyLook', 'pasteLook', 'saveLook', 'resetLook'),
        ],
      },
      { label: strings.photo, submenu: items('keep', 'reject', 'clearMarks', 'takeRaw', '-', 'develop', 'developPhoto', 'developSelection', '-', 'shift', 'reveal') },
      {
        label: strings.view,
        submenu: [
          ...items('areaSelect', 'areaLab', '-', 'grid', 'single', 'info', '-', 'recipes', 'library', 'before', '-', 'previous', 'next', 'newest', 'oldest', '-',
            'zoomIn', 'zoomOut', 'zoomFit', 'zoomFull', '-'),
          { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
        ],
      },
      { label: strings.window, submenu: [{ role: 'minimize' }, { role: 'zoom' }] },
      { label: strings.help, submenu: items('tour', 'help', 'safety', '-', 'projectPage') },
    ]);
    Menu.setApplicationMenu(bar);
  }
  build();

  return {
    /** @param {string[]} enabled @param {string[]} checked names of commands; unknown ones have no effect */
    setState(enabled, checked) {
      state = { enabled: new Set(enabled), checked: new Set(checked) };
      for (const name of Object.keys(COMMANDS)) {
        const entry = bar.getMenuItemById(name);
        if (!entry) continue;
        entry.enabled = state.enabled.has(name);
        if (COMMANDS[name].checkbox) entry.checked = state.checked.has(name);
      }
    },
    /** A context menu at the pointer. @param {string[]} names commands and '-' */
    popup(names) {
      Menu.buildFromTemplate(names.map((name) => item(name, true))).popup({ window });
    },
  };
}

module.exports = { createMenus, COMMANDS, SEPARATOR, isCommand };
