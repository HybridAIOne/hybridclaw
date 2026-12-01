/**
 * What the gateway tells the worker's `browser_take_over` tool about a
 * take-over it polls. Once a take-over has ended the gateway names why, so
 * the tool never has to guess: only `handed_back` means the user said they
 * were done. `lost` is a take-over the gateway does not know (it restarted,
 * or the ending was too long ago to remember).
 *
 * NOT the phone's view of the take-over; the phone only connects and finishes.
 */
export const TAKE_OVER_END_REASONS = [
  'handed_back',
  'timed_out',
  'replaced',
  'lost',
] as const;

export type TakeOverEndReason = (typeof TAKE_OVER_END_REASONS)[number];

export type TakeOverStatus =
  | { state: 'waiting' | 'active' }
  | { state: 'ended'; reason: TakeOverEndReason; remember: boolean };
