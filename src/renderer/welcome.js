import { h, icon } from './dom.js';
import { changeFolder, shortPath } from './finish.js';
import { t } from './i18n.js';
import { setMode, state } from './state.js';

const root = document.getElementById('welcome');
const DESTINATIONS = ['backupDir', 'uploadDir', 'editDir', 'developDir'];

/**
 * @param {{ sources: object[], status: string, openSource: (path: string) => void, pickFolder: () => void }} view
 */
export function renderWelcome(view) {
  const { sources, status, openSource, pickFolder } = view;
  const cards = sources.filter((s) => s.isCard);
  const cardList = cards.length
    ? cards.map((source) => h('button.source', { onclick: () => openSource(source.path) },
      icon('card'), h('span.source-name', null, source.name), h('span.source-open', null, t('open'))))
    : h('div.source.none', null, icon('card'), h('span.source-name', null, t('noCard')), h('span.dim', null, t('noCardHint')));
  const folders = DESTINATIONS.map((name) => h('div.destination', null,
    h('div.destination-text', null, h('strong', null, t(name)), h('span.dim', null, t(`${name}Hint`))),
    h('span.path', { title: state.settings[name] || '' }, shortPath(state.settings[name])),
    h('button.link', {
      onclick: async () => {
        if (await changeFolder(name)) renderWelcome(view);
      },
    }, t('change'))));
  root.replaceChildren(h('div.welcome-box', null,
    h('h1', null, t('welcomeTitle')),
    h('p.lead', null, t('welcomeLead')),
    status && h('p.status', { role: 'status' }, status),
    h('h3', null, t('cards')),
    cardList,
    h('div.welcome-actions', null, h('button', { onclick: pickFolder }, t('chooseFolder')),
      h('button.quiet', { onclick: () => setMode('library') }, icon('film'), t('libraryTitle'))),
    h('h3', null, t('destinations')),
    folders));
}
