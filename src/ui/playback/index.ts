// Playback: the UI's state over the engine's message API (ADR 0005).

export {
  initialPlaybackState,
  playbackReducer,
  SPEEDS,
  type LogEntry,
  type PlaybackAction,
  type PlaybackState,
  type PlaybackStatus,
  type Speed,
} from "./reducer.ts";
export { TIMER_INTERVAL_MS, usePlayback, type Playback } from "./usePlayback.ts";
