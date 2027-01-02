import type { Preferences } from "./domain";

const defaultWritingSize = 17;

export function writingScale(preferences: Pick<Preferences, "font_size">): number {
  return preferences.font_size / defaultWritingSize;
}
