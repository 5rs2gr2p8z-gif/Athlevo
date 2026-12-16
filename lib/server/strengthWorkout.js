/*
 * Server entry for the strength-workout core. The logic lives in ONE file,
 * js/strengthWorkout.js, which the browser loads as a classic script; it is
 * imported here for its side effect so server and client can never drift.
 */
import "../../js/strengthWorkout.js";

export const ST = globalThis.AthlevoStrengthWorkout;
