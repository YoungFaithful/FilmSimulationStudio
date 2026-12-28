// In the settings: the copies of the camera's settings file, which hold its serial number and a Wi-Fi password.
import { h } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';

export function cameraFiles() {
  const result = h('span.dim', { role: 'status' });
  const button = h('button', { onclick: async () => {
    button.disabled = true;
    result.textContent = await window.ft.deleteCameraSettings().then((count) => t('camFilesDeleted', count), () => t('camFailed'));
    button.disabled = false;
  } }, icon('trash'), t('camFilesDelete'));
  return h('div.camera-files', null, h('p.dim', null, t('camFilesText')), h('div', null, button, result));
}
