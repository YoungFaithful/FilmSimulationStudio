/**
 * Raw Fujifilm MakerNote values -> display names. Pure functions, unknown values give undefined.
 * Source of the values: ExifTool, lib/Image/ExifTool/FujiFilm.pm
 */

type Names = Record<number, string>;
/** A raw number of the MakerNote, undefined when the file has none. */
type Raw = number | undefined;

// 0x1401 FilmMode
const FILM_MODES: Names = {
  0x000: 'Provia', 0x100: 'Studio Portrait', 0x110: 'Studio Portrait Enhanced Saturation',
  0x120: 'Astia', 0x130: 'Studio Portrait Increased Sharpness', 0x200: 'Velvia', 0x300: 'Studio Portrait Ex',
  0x400: 'Velvia', 0x500: 'Pro Neg. Std', 0x501: 'Pro Neg. Hi', 0x600: 'Classic Chrome', 0x700: 'Eterna',
  0x800: 'Classic Negative', 0x900: 'Eterna Bleach Bypass', 0xa00: 'Nostalgic Neg', 0xb00: 'Reala ACE',
  0xc00: 'Forte Chrome',
};

// 0x1003 Saturation doubles as the film simulation for everything without colour.
const MONOCHROME_MODES: Names = {
  0x300: 'Monochrome', 0x301: 'Monochrome R', 0x302: 'Monochrome Ye', 0x303: 'Monochrome G', 0x310: 'Sepia',
  0x500: 'Acros', 0x501: 'Acros R', 0x502: 'Acros Ye', 0x503: 'Acros G',
};

const WHITE_BALANCES: Names = {
  0x0: 'Auto', 0x1: 'Auto (white priority)', 0x2: 'Auto (ambience priority)', 0x100: 'Daylight', 0x200: 'Shade',
  0x300: 'Fluorescent 1', 0x301: 'Fluorescent 2', 0x302: 'Fluorescent 3', 0x303: 'Warm White Fluorescent',
  0x304: 'Living Room Warm White Fluorescent', 0x400: 'Incandescent', 0x500: 'Flash', 0x600: 'Underwater',
  0xf00: 'Custom 1', 0xf01: 'Custom 2', 0xf02: 'Custom 3', 0xf03: 'Custom 4', 0xf04: 'Custom 5', 0xff0: 'Kelvin',
};

const EFFECT_STRENGTHS: Names = { 0: 'Off', 32: 'Weak', 64: 'Strong' };
const GRAIN_SIZES: Names = { 16: 'Small', 32: 'Large' };
const DRIVE_MODES: Names = { 0: 'Single', 1: 'Continuous Low', 2: 'Continuous High' };

/** The monochrome names win: such files either lack FilmMode or carry a meaningless one. */
const filmSimulation = (filmMode: Raw, saturation: Raw) => MONOCHROME_MODES[saturation!] ?? FILM_MODES[filmMode!];

const whiteBalance = (raw: Raw) => WHITE_BALANCES[raw!];

/** Colour Chrome Effect and Colour Chrome FX Blue */
const effectStrength = (raw: Raw) => EFFECT_STRENGTHS[raw!];

/** e.g. 'Off', 'Weak', 'Strong Large' */
function grainEffect(roughness: Raw, size: Raw) {
  const strength = EFFECT_STRENGTHS[roughness!];
  if (!strength || strength === 'Off') return strength;
  return GRAIN_SIZES[size!] ? `${strength} ${GRAIN_SIZES[size!]}` : strength;
}

/** Shadow/highlight value as shown in the camera menu: -2 ... +4 */
const tone = (raw: Raw) => (Number.isFinite(raw) ? 0 - raw! / 16 : undefined);

/** Only the lowest byte is the mode; the rest of 0x1103 encodes the speed. */
const driveMode = (raw: Raw) => (Number.isFinite(raw) ? DRIVE_MODES[raw! & 0xff] : undefined);

/** 'DR200' etc. The camera writes one tag for a manual setting and the other for DR Auto. */
function dynamicRange(manualPercent: Raw, autoPercent: Raw) {
  const percent = manualPercent || autoPercent;
  return percent ? `DR${percent}` : undefined;
}

export { filmSimulation, whiteBalance, effectStrength, grainEffect, tone, driveMode, dynamicRange };
