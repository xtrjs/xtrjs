import { clamp } from './helpers';

export function brightness(v: number): number {
  return clamp(v, 0, 1);
}
