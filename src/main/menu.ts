import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';
import type { CommandName, MenuEntry, Send } from '../shared/ipc.js';
import type { Flow, FlowStep } from '../shared/types.js';
import type { Strings } from './strings.js';

const SEPARATOR = '-';
/**
 * Everything the menu bar and the context menus offer. A command is carried out by the page (src/renderer/commands.ts),
 * which also says which commands are possible right now. `accelerator` works from the menu; `key` is a single key that
 * the page handles itself, so it is only written behind the name. `step`: the key does nothing while the user has hidden that
 * step, and is not shown; the command itself stays here.
 */
const COMMANDS: Record<CommandName, { accelerator?: string; key?: string; checkbox?: boolean; step?: FlowStep }> = {
  open: { accelerator: 'CmdOrCtrl+O' },
  changeSource: {},
  eject: {},
  importLooks: {},
  exportLooks: {},
  folders: {},
  settings: { accelerator: 'CmdOrCtrl+,' },
  flow: {},
  finish: { accelerator: 'CmdOrCtrl+Return' },
  upload: {},
  undo: { accelerator: 'CmdOrCtrl+Z' },
  redo: { accelerator: 'CmdOrCtrl+Shift+Z' },
  selectAll: { accelerator: 'CmdOrCtrl+A' },
  selectNone: { accelerator: 'CmdOrCtrl+Shift+A' },
  toggleSelect: { key: 'S' },
  copyLook: { accelerator: 'CmdOrCtrl+Shift+C' },
  pasteLook: { accelerator: 'CmdOrCtrl+Shift+V' },
  saveLook: { accelerator: 'CmdOrCtrl+S' },
  resetLook: { accelerator: 'CmdOrCtrl+Alt+R' },
  drop: { key: '⌫', step: 'cull', checkbox: true },
  keepRaw: { key: 'R', step: 'cull', checkbox: true },
  develop: { key: 'D', step: 'develop' },
  developPhoto: { accelerator: 'CmdOrCtrl+E' },
  developSelection: { accelerator: 'CmdOrCtrl+Shift+E' },
  shift: { key: 'T' },
  locationSet: {},
  locationCopy: {},
  locationPaste: {},
  locationRemove: {},
  locationReset: {},
  noLocation: { checkbox: true },
  share: {},
  reveal: { accelerator: 'CmdOrCtrl+Shift+R' },
  areaSelect: { accelerator: 'CmdOrCtrl+1', checkbox: true },
  areaLab: { accelerator: 'CmdOrCtrl+2', checkbox: true },
  areaCamera: { accelerator: 'CmdOrCtrl+5', checkbox: true },
  grid: { key: 'Esc' },
  single: { key: '↩' },
  info: { key: 'I', checkbox: true },
  recipes: { accelerator: 'CmdOrCtrl+3', checkbox: true },
  adjust: { accelerator: 'CmdOrCtrl+4', checkbox: true },
  library: { key: 'L', step: 'develop' },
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

const isCommand = (name: string): name is CommandName => Object.hasOwn(COMMANDS, name);

export type Menus = ReturnType<typeof createMenus>;

function createMenus({ window, strings, send, flow }: { window: BrowserWindow; strings: Strings; send: Send; flow: Flow | null }) {
  let state = { enabled: new Set<CommandName>(), checked: new Set<CommandName>() };
  let bar: Menu | null = null;

  function item(name: MenuEntry, popup = false): MenuItemConstructorOptions {
    if (name === SEPARATOR) return { type: 'separator' };
    const { accelerator, checkbox, step, key: sign } = COMMANDS[name];
    const key = sign && !(step && flow?.[step] === false) && (process.platform === 'darwin' ? sign : strings.keys[sign as keyof Strings['keys']] || sign);
    const label = strings.commands[name];
    return {
      id: name, accelerator: accelerator!, label: key ? `${label}  (${key})` : label, type: checkbox ? 'checkbox' : 'normal',
      enabled: state.enabled.has(name), checked: Boolean(checkbox) && state.checked.has(name),
      click: () => send('command', { name, popup }),
    };
  }
  const items = (...names: MenuEntry[]) => names.map((name) => item(name));

  const LOCATION: MenuEntry[] = ['locationSet', 'locationCopy', 'locationPaste', 'locationRemove', 'locationReset'];
  /** Together in one submenu, wherever they are offered. A context menu has only what is possible for its photos. */
  const locationMenu = (popup = false): MenuItemConstructorOptions[] =>
    [{ label: strings.location, submenu: LOCATION.filter((name) => !popup || state.enabled.has(name as CommandName)).map((name) => item(name, popup)) }];

  function build() {
    bar = Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' } as const] : []),
      {
        label: strings.file,
        submenu: [
          ...items('open', 'changeSource', 'eject', '-', 'finish', 'upload', '-', 'importLooks', 'exportLooks', '-', 'folders', 'flow', 'settings', '-'),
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
      { label: strings.photo, submenu: items('drop', 'keepRaw', '-', 'develop', 'developPhoto', 'developSelection', '-', 'shift').concat(locationMenu(), items('share', 'reveal')) },
      {
        label: strings.view,
        submenu: [
          ...items('areaSelect', 'areaLab', 'areaCamera', '-', 'grid', 'single', 'info', '-', 'recipes', 'adjust', 'library', 'before', 'noLocation', '-', 'previous', 'next', 'newest', 'oldest', '-',
            'zoomIn', 'zoomOut', 'zoomFit', 'zoomFull', '-'),
          { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as const]),
        ],
      },
      { label: strings.window, submenu: [{ role: 'minimize' }, { role: 'zoom' }] },
      { label: strings.help, submenu: items('tour', 'help', 'safety', '-', 'projectPage') },
    ]);
    Menu.setApplicationMenu(bar);
  }
  build();

  return {
    /** What the user wants to do has changed. */
    setFlow(next: Flow | null) {
      flow = next;
      build();
    },
    /** Unknown names have no effect. */
    setState(enabled: CommandName[], checked: CommandName[]) {
      state = { enabled: new Set(enabled), checked: new Set(checked) };
      for (const name of Object.keys(COMMANDS) as CommandName[]) {
        const entry = bar!.getMenuItemById(name);
        if (!entry) continue;
        entry.enabled = state.enabled.has(name);
        if (COMMANDS[name].checkbox) entry.checked = state.checked.has(name);
      }
    },
    /** A context menu at the pointer. */
    popup(names: MenuEntry[]) {
      Menu.buildFromTemplate(names.flatMap((name) => (name === 'locationSet' ? locationMenu(true) : item(name, true)))).popup({ window });
    },
  };
}

export { createMenus, COMMANDS, SEPARATOR, isCommand };
