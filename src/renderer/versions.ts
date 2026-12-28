// How developed pictures of a photo are called.
import { filmById } from '../core/look.mjs';
import type { VersionLite } from '../shared/types.js';
import { t } from './i18n.js';

/** 'classic-chrome' -> "Classic Chrome", 'kueste-meer' -> "Kueste meer" */
export function lookLabel(look: string | undefined) {
  const name = (look || '').replace(/-simulated$/, '');
  return filmById(name)?.label ?? (name ? name[0]!.toUpperCase() + name.slice(1).replaceAll('-', ' ') : t('developedVersion'));
}
export const versionTitle = (version: VersionLite) => `${version.name} · ${t(version.place === 'original' ? 'besideOriginal' : 'inFolder')}`;
