import type { Source } from '../shared/types.js';
import { run } from './commands.js';
import { h } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';

const root = document.getElementById('welcome')!;

export function renderWelcome(view: { sources: Source[]; status: string; openSource: (path: string) => void; pickFolder: () => void }) {
  const { sources, status, openSource, pickFolder } = view;
  const cards = sources.filter((s) => s.isCard);
  const cardList = cards.length
    ? cards.map((source) => h('button.source', { onclick: () => openSource(source.path) },
      icon('card'), h('span.source-name', null, source.name), h('span.source-open', null, t('open'))))
    : h('div.source.none', null, icon('card'), h('div', null, h('strong.source-name', null, t('noCard')), h('p.dim', null, t('noCardHint'))));
  root.replaceChildren(h('div.welcome-box', null,
    h('h1', null, t('welcomeTitle')),
    h('p.lead', null, t('welcomeLead')),
    status && h('p.status', { role: 'status' }, status),
    h('h3', null, t('cards')),
    cardList,
    h('div.welcome-actions', null, h(`button${cards.length ? '' : '.primary'}`, { onclick: pickFolder }, icon('folder'), t('chooseFolder')),
      h('button.quiet', { onclick: () => run('library') }, icon('recipes'), t('libraryTitle')))));
}
