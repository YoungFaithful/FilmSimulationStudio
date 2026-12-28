// Writing a look into one of the camera's custom slots C1 to C7. Deliberately not implemented: neither here nor in the
// camera helper is there any command for it. This file only marks the place where it will be connected.
import type { Look } from '../core/look.mjs';

export const SEND_TO_CAMERA: boolean = false;

/** @param _look a complete look @param _slot 1 to 7 */
export async function sendToCamera(_look: Look, _slot: number) {
  throw new Error('not available');
}
