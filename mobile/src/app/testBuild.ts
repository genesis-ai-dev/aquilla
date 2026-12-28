// Switches that only builds made for testing turn on. The committed values are what a build for other people gets:
// the Tailscale test build's patch (_scratch-keep/phone-test) turns them on; the public build's patch leaves them.

/**
 * "Pretend to be offline" (You → Testing) and "Pretend there is no signal" (Preferences → Data). Off: the switches
 * don't show, and a stored "on" is dropped at start, so nobody is left with an Offline strip while they have signal
 * (Sam, Dec 14: a mis-tap next to Data saver on build 263481329 looked exactly like real offline).
 */
export const PRETEND_OFFLINE_SWITCH: boolean = false
