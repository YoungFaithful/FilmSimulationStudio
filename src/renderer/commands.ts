// Everything the user can do, under one name each. Buttons, menu bar, context menus and keys all run these, so nothing can
// exist for the keyboard only. The names and the order in the menus are in src/main/menu.ts.
import type { CommandName, IpcEvents, MenuEntry } from '../shared/ipc.js';
import { state, type PagePhoto } from './state.js';

const { ft } = window;
/** In a text field these mean the text, even while a dialog is open. */
const TEXT_COMMANDS: Partial<Record<CommandName, () => void>> = {
  selectAll: () => (document.activeElement as HTMLInputElement).select(), undo: () => document.execCommand('undo'), redo: () => document.execCommand('redo'),
};
export interface Command {
  run: () => unknown;
  /** Whether it is possible right now. */
  when?: () => unknown;
  /** Whether its menu entry has a check mark. */
  isOn?: () => boolean;
}
const commands = new Map<CommandName, Command>();
let timer: ReturnType<typeof setTimeout> | 0 = 0;
let popupPhotos: PagePhoto[] | null = null;

export const isTyping = () => Boolean(document.activeElement?.matches('input[type="text"], input[type="number"]'));
const isBlocked = () => Boolean(document.querySelector('dialog[open]')) || document.body.ariaBusy === 'true';

export function defineCommands(entries: Partial<Record<CommandName, Command>>) {
  for (const [name, command] of Object.entries(entries) as [CommandName, Command][]) commands.set(name, command);
}

/** Whether there is something it could act on; what buttons show. */
export const isPossible = (name: CommandName) => Boolean(commands.get(name)) && (!commands.get(name)!.when || Boolean(commands.get(name)!.when!()));
/** The same, but not behind a dialog or while a card is read. */
export const can = (name: CommandName) => (isTyping() && TEXT_COMMANDS[name] ? true : !isBlocked() && isPossible(name));

/** Runs something about other photos than the selection. */
export function about<Result>(photos: PagePhoto[] | null, action: () => Result) {
  state.menuPhotos = photos;
  try {
    return action();
  } finally {
    state.menuPhotos = null;
  }
}

/** @returns whether it was possible */
export function run(name: CommandName) {
  if (!can(name)) return false;
  if (isTyping() && TEXT_COMMANDS[name]) TEXT_COMMANDS[name]!();
  else commands.get(name)!.run();
  syncMenu();
  return true;
}

/** A choice in the menu bar or in a context menu. */
export const runFromMenu = ({ name, popup }: IpcEvents['command']) => about(popup ? popupPhotos : null, () => run(name));

function sendState() {
  clearTimeout(timer);
  timer = 0;
  const names = [...commands.keys()];
  return ft.setMenuState(names.filter(can), names.filter((name) => commands.get(name)!.isOn?.()));
}
/** Tells the menu bar what is possible now; many changes at once lead to one message. */
export function syncMenu() {
  timer ||= setTimeout(sendState, 60);
}

/** Opens a context menu. @param photos what it is about; null: the selection */
export async function popupMenu(names: MenuEntry[], photos: PagePhoto[] | null) {
  popupPhotos = photos;
  await about(photos, sendState);
  await ft.popupMenu(names);
  syncMenu();
}
