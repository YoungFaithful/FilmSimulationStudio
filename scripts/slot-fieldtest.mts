// Supervised test of one field of one custom setting, the only way to try something that ProvenOnCamera (native/macos/develop/slots.swift)
// does not list yet. Not part of the app. Run it only with the owner at the camera, after a build:
//
//   node scripts/slot-fieldtest.mts --slot 2 --name "SUNDAY WALK" --field clarity --to -1 --i-am-supervised
//
// Only read all seven, nothing is written and no settings file is saved:
//
//   node scripts/slot-fieldtest.mts --read --i-am-supervised
//
//   --slot N      1 to 7
//   --name TEXT   the exact name of the slot in the camera; '' for a slot without a name
//   --field NAME  one field as in src/core/slots.mts, or `name`; not imageSize, quality, lensOptimizer, colourSpace
//   --to VALUE    as the camera shows it: -1, 0.5, DR400 as 400, 5600; for lists the camera's number, for example 0x8006 for the white balance Shade
//   --i-am-supervised   needed for a real camera
//
// It reads all seven slots, saves the camera's settings file, writes one field, reads it back and reports. Every command is
// printed. One field per run. To put a value back, run it again with the old value.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { SlotField } from '../src/core/slots.mts';
import type { SlotContent } from '../src/shared/types.ts';

const root = join(import.meta.dirname, '..');
const out = join(root, 'out/src');
/** An address and not a path: on Windows `import('D:\\…')` is refused. */
const urlOf = (file: string) => pathToFileURL(join(out, file)).href;
const { CameraLooks } = await import(urlOf('main/camera-looks.js')) as typeof import('../src/main/camera-looks.ts');
const { createCameraLibrary } = await import(urlOf('core/camera-library.js')) as typeof import('../src/core/camera-library.ts');
const { jsonFile } = await import(urlOf('core/store.js')) as typeof import('../src/core/store.ts');
const { CAMERA_FIELDS, isIdle, isSameValue, isSlotName, propertyOf, signedValue, SLOT_FIELDS, SLOT_VALUES } = await import(urlOf('core/slots.mjs')) as typeof import('../src/core/slots.mts');

function refuse(reason: string): never {
  console.error(`NOT STARTED: ${reason}`);
  process.exit(2);
}
/** Written ×10 in the camera. */
const TENTHS: SlotField[] = ['monoWarmCool', 'monoMagentaGreen', 'highlight', 'shadow', 'colour', 'sharpness', 'clarity'];
const NOISE = [0x8000, 0x7000, 0x4000, 0x3000, 0x2000, 0x1000, 0, 0x6000, 0x5000]; // -4 to +4
const signed = (field: SlotField) => TENTHS.includes(field) || field === 'wbShiftRed' || field === 'wbShiftBlue';
function rawOf(field: SlotField, text: string) {
  const number = Number(text);
  if (!text.trim() || !Number.isFinite(number)) return undefined;
  if (field === 'noiseReduction' && !text.startsWith('0x')) return NOISE[number + 4];
  const value = TENTHS.includes(field) ? Math.round(number * 10) : number;
  return value < 0 ? value + 0x10000 : value;
}
const shown = (field: SlotField, raw: number) => {
  const hex = `0x${raw.toString(16).toUpperCase().padStart(4, '0')}`;
  if (field === 'noiseReduction') return `${NOISE.indexOf(raw) < 0 ? '?' : NOISE.indexOf(raw) - 4} (${hex})`;
  return `${TENTHS.includes(field) ? signedValue(raw) / 10 : signed(field) ? signedValue(raw) : raw} (${hex})`;
};

let options: Record<string, string | boolean | undefined>;
try {
  options = parseArgs({
    options: { slot: { type: 'string' }, name: { type: 'string' }, field: { type: 'string' }, to: { type: 'string' }, read: { type: 'boolean' }, 'i-am-supervised': { type: 'boolean' } },
    allowNegative: false, args: process.argv.slice(2).flatMap((arg, i, all) => (all[i - 1] === '--to' ? [] : arg === '--to' ? [`--to=${all[i + 1] ?? ''}`] : [arg])), // "--to -1"
  }).values;
} catch (error) {
  refuse((error as Error).message);
}
const isFake = Boolean(process.env.FSS_FAKE_CAMERA);
if (!isFake && !options['i-am-supervised']) refuse('a real camera needs --i-am-supervised. For a trial run set FSS_FAKE_CAMERA=1.');
const ARGUMENTS = ['slot', 'field', 'to', 'name'] as const;
const isReadOnly = Boolean(options.read);
if (isReadOnly && ARGUMENTS.some((name) => options[name] !== undefined)) refuse('--read stands alone');
if (!isReadOnly) for (const name of ARGUMENTS) {
  if (typeof options[name] !== 'string') refuse(`--${name} is missing`);
  if (process.argv.filter((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`)).length !== 1) refuse(`exactly one --${name} per run`);
}
const slot = Number(options.slot);
const field = options.field as SlotField | 'name';
const to = options.to as string;
const WRITABLE = SLOT_FIELDS.filter((name) => !CAMERA_FIELDS.includes(name));
if (!isReadOnly) checkField();
const raw = isReadOnly || field === 'name' ? undefined : rawOf(field, to);
if (!isReadOnly && (field === 'name' ? !isSlotName(to) : raw === undefined || !SLOT_VALUES[field].includes(raw))) refuse(`${field} cannot be ${JSON.stringify(to)}`);
function checkField() {
  if (!Number.isInteger(slot) || slot < 1 || slot > 7) refuse('--slot must be 1 to 7');
  if (field !== 'name' && !WRITABLE.includes(field)) refuse(`--field must be one of: name, ${WRITABLE.join(', ')}`);
}

// Kept for good: the files are needed for a comparison and in an emergency. They hold the serial number and the Wi-Fi password.
const folder = process.env.FSS_USERDATA ?? (isFake ? refuse('set FSS_USERDATA to a throw-away folder for a trial run') : join(homedir(), 'xt5-slottest'));
mkdirSync(folder, { recursive: true, mode: 0o700 });
const camera = new CameraLooks({
  binary: join(root, 'native/macos/build/filmsimulationstudio-develop'), logFile: join(folder, `fieldtest-${Date.now()}.log`), folder: join(folder, 'settings'),
  library: createCameraLibrary(jsonFile(join(folder, 'camera-library.json'), (keptAs) => console.error(`damaged file kept as ${keptAs}`))),
  develop: { batch: null, close: async () => {}, unavailable: null, halted: null, halt() {} } as unknown as ConstructorParameters<typeof CameraLooks>[0]['develop'],
  send: () => {}, allowUnproven: !isReadOnly, onLog: (line) => console.log(line),
});
await camera.prepare();

async function end(code: number, text: string): Promise<never> {
  await camera.dispose();
  console.log(`\n${text}\nFiles: ${folder}`);
  process.exit(code);
}
const failed = (error: { code: string; reason: string; powerCycle?: boolean; restart?: boolean; written?: string[]; refused?: string | undefined; uncertain?: string | undefined }) => end(1, [
  `STOPPED (${error.code}): ${error.reason}`, `Written and confirmed: ${error.written?.join(', ') || 'nothing'}`, error.refused && `Refused by the camera: ${error.refused}`,
  error.uncertain && `NOT KNOWN whether it was stored: ${error.uncertain}`,
  error.powerCycle ? 'SWITCH THE CAMERA OFF, unplug the cable, switch it on. Do not repeat the command.'
    : error.restart ? 'The slot pointer is back where it was. SWITCH THE CAMERA OFF AND ON before the next write, then look at the slot in the camera.' : '',
].filter(Boolean).join('\n'));

const read = await camera.read();
if (read.error) await failed(read.error);
else if (isReadOnly) {
  const rows = [['', ...read.slots.map((s) => `C${s.slot}`)], ['name', ...read.slots.map((s) => JSON.stringify(s.name))], ...SLOT_FIELDS.map((name) => [name, ...read.slots.map((s) => shown(name, s.values[name]))])];
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  await end(0, [`${read.model}, firmware ${read.firmware}, camera on C${read.selected}, pointer put back and read back`, '', ...rows.map((row) => row.map((text, i) => text.padEnd(widths[i]!)).join('  ').trimEnd()), '', 'OK: seven slots read, nothing written.'].join('\n'));
} else {
  const current = read.slots[slot - 1]!;
  if (current.name !== options.name) await end(1, `NOT WRITTEN: slot ${slot} is named ${JSON.stringify(current.name)}, not ${JSON.stringify(options.name)}.`);
  const target: SlotContent = field === 'name' ? { name: to, values: current.values } : { name: current.name, values: { ...current.values, [field]: raw! } };
  const from = field === 'name' ? JSON.stringify(current.name) : shown(field, current.values[field]);
  if (field === 'name' ? current.name === to : isSameValue(field, current.values[field], raw!)) await end(1, `NOT WRITTEN: ${field} already is ${from}.`);
  if (field !== 'name' && isIdle(field, target.values)) await end(1, `NOT WRITTEN: with the other values of this slot, ${field} has no effect.`);
  if (field === 'whiteBalance' || field === 'kelvin') console.log('\nNOTE: the camera changes both white balance shifts along with this field, so they are written again with their old values.');
  if (slot === read.selected) console.log(`\nNOTE: the camera is on slot ${slot}. This has not been tried before.`);
  console.log(`\nC${slot} ${JSON.stringify(current.name)}: ${field}${field === 'name' ? '' : ` (0x${propertyOf(field).toString(16).toUpperCase()})`} ${from} -> ${field === 'name' ? JSON.stringify(to) : shown(field, raw!)}\n`);
  const result = await camera.write({ slot, expected: current, target });
  if (result.error) await failed(result.error);
  else {
    await end(0, [`OK: written and read back: ${[...(result.isNameWritten ? ['name'] : []), ...result.written].join(', ')}. All other fields are unchanged.`,
      `Before: ${from}`, 'Now switch the camera off and on, look at the slot in the camera menu, and run again with the old value to put it back.'].join('\n'));
  }
}
