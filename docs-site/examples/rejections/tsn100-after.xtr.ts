import { clamp } from './math.xtr';

export function brightness(v: number): number {
  return clamp(v, 0, 1);
}
