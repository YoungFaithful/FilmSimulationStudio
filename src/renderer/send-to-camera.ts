// Writing a look into one of the camera's custom slots C1 to C7. Deliberately not implemented: neither here nor in the
// camera helper is there any command for it. This file only marks the place where it will be connected.
export const SEND_TO_CAMERA = false;

/** @param {object} _look a complete look @param {number} _slot 1 to 7 */
export async function sendToCamera(_look, _slot) {
  throw new Error('not available');
}
