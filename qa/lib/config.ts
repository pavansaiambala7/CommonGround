/** Where the running product is. Everything can be changed from the environment. */
export const UI = process.env.QA_UI ?? 'http://localhost:4010';
export const API_ORIGIN = process.env.QA_API ?? 'http://localhost:4000';
export const API = `${API_ORIGIN}/api`;
export const WHEP = process.env.QA_WHEP ?? 'http://localhost:8889';

/** Seed of every random choice. Printed in the report. */
export const SEED = Number(process.env.QA_SEED ?? 1);

/**
 * How long one action of a person may take before we say "the person could not do it".
 * A control that does not react within 8 s on a healthy network is not usable in an emergency.
 */
export const ACTION_MS = 8000;

/**
 * How long news may take to reach another connected person on a healthy network.
 * The server promises a sign of life every 2 s (CONTRACT, `hb`), so a page that has seen nothing new
 * for one such period plus one second of drawing is behind.
 */
export const SETTLE_MS = 3000;
