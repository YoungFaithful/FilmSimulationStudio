import type { FtApi } from '../shared/ipc.js';

declare global {
  interface Window {
    /** The main process, see src/main/preload.ts. */
    ft: FtApi;
  }
}
