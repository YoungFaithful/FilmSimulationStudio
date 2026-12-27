'use strict';
/** Up to version 0.1.0 the app had another name. Everything that still has to know it is here. */
const fs = require('node:fs');
const path = require('node:path');

const OLD_APP_NAME = 'Fototresor';
/** Name of the list in kept-rejects folders. Only read and tidied away, never written. */
const OLD_REJECTS_LIST = '.fototresor-rejects';

// Not the caches: they are rebuilt.
const STORES = ['settings', 'marks', 'history', 'shifts', 'copies'].map((name) => `${name}.json`);

/**
 * Copies the stores of the old user-data folder, which lies next to the new one, on the first start under the new
 * name. The old folder is not changed. Electron creates the new folder before any of our code runs, so "first start"
 * means that it holds no store yet. Call before createStore().
 * @param {string} userData the new folder
 * @returns {string[]} the files copied
 */
function carryOverStores(userData) {
  const oldFolder = path.join(path.dirname(userData), OLD_APP_NAME);
  if ([...STORES, 'meta-cache.json'].some((name) => fs.existsSync(path.join(userData, name)))) return [];
  const found = STORES.filter((name) => fs.existsSync(path.join(oldFolder, name)));
  if (!found.length) return [];
  fs.mkdirSync(userData, { recursive: true });
  try {
    for (const name of found) fs.copyFileSync(path.join(oldFolder, name), path.join(userData, name), fs.constants.COPYFILE_EXCL);
  } catch (err) {
    // All or nothing: a part of them would keep the next start from trying again.
    for (const name of found) fs.rmSync(path.join(userData, name), { force: true });
    throw err;
  }
  return found;
}

module.exports = { carryOverStores, OLD_APP_NAME, OLD_REJECTS_LIST };
