'use strict';

/**
 * CAMERA CLOCK RULE: the date and time the camera wrote decide the day of a photo, wherever the computer is.
 * The clock reading is therefore turned into ms as if it were local time here, so that formatting it locally
 * (headings, day folders) gives the camera's reading back. The result depends on this computer's time zone:
 * store the text, never only the number.
 *
 * @param {string} wallClock 'YYYY-MM-DDTHH:MM:SS[.mmm]'
 * @returns {number} ms, NaN when invalid
 */
const wallClockToTime = (wallClock) => Date.parse(wallClock); // no zone suffix means local time

/**
 * Moves the clock reading, not the instant: +60 on 01:30 always reads 02:30, also in a night when this
 * computer changes to or from summer time.
 */
function shiftTime(time, minutes) {
  if (!minutes) return time;
  const d = new Date(time);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes() + minutes,
    d.getSeconds(), d.getMilliseconds()).getTime();
}

module.exports = { wallClockToTime, shiftTime };
