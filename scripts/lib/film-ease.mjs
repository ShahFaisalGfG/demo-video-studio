// The one movement curve of film mode, without any imports, so that the browser can load it too.

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** Quintic ease from 0 to 1 with zero speed and zero acceleration at both ends. */
export function ease(t) {
  const x = clamp(t, 0, 1);
  return x * x * x * (10 + x * (6 * x - 15));
}
