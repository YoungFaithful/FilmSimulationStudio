// What the photographer decides about a photo. Every photo is kept unless it is dropped; "Keep RAW" also takes its RAW file along.
// Rules only, so that they can be tested. Nothing here deletes anything: src/core/plan.ts reads the marks.
import type { Mark, PhotoLite } from '../shared/types.js';

/** One at a time. `null`: kept, the normal case, which needs no mark. */
export type Decision = 'dropped' | 'raw' | null;

/**
 * Also reads the marks of earlier versions the way the plan does: `keep` was an answer of its own and means kept, against a
 * contradictory `reject` too; `reject` counts more than `raw`.
 */
export const decisionOf = (mark: Mark): Decision => (mark.reject && !mark.keep ? 'dropped' : mark.raw ? 'raw' : null);

/** `edit`, set before 0.3.0, is no decision of today but still protects the RAW file, so it stays. */
const withDecision = (mark: Mark, decision: Decision): Mark => ({
  ...(mark.edit && { edit: true }), ...(decision === 'dropped' && { reject: true }), ...(decision === 'raw' && { raw: true }),
});

/** Whether the RAW file needs a decision: a photo that is only a RAW file is the photo. */
export const hasExtraRaw = (photo: Pick<PhotoLite, 'image' | 'raw'>) => Boolean(photo.raw && photo.image);

/** The same button or key again takes the decision back, for several photos when it holds for all of them. */
export const isTakenBack = (marks: Mark[], decision: Decision) => marks.length > 0 && marks.every((mark) => decisionOf(mark) === decision);

/** @param isBack see isTakenBack() */
export function decided(mark: Mark, decision: 'dropped' | 'raw', isBack: boolean): Mark {
  if (!isBack) return withDecision(mark, decision);
  // Earlier versions could mark a rejected photo for its RAW file as well. No longer dropped, that wish counts again.
  return withDecision(mark, decision === 'dropped' && mark.raw ? 'raw' : null);
}
