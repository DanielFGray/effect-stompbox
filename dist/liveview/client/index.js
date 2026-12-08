import { LiveClient } from './Applier.js';
/**
 * Connects to the session the SSR page named (and joins as the user it
 * named), or to a fresh one when the page carries no `__lv` (no SSR).
 */
export const start = (options = {}) => {
    const url = new URL(`ws://${location.host}/live`);
    const session = window.__lv?.session;
    if (session !== undefined)
        url.searchParams.set('session', session);
    new LiveClient(url.toString(), options.mounts ?? new Map()).start();
};
