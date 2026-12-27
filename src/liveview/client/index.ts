/**
 * The liveview browser client. An app with mounts writes its own entry that
 * calls `start({ mounts })` with the registry its server gets, and passes
 * that entry's path to `Gateway.layer({ client })`.
 *
 * This module is bundled for the browser, so it imports no server code.
 */
import type { Registry } from '../LiveMount.ts'
import { LiveClient } from './Applier.ts'

/**
 * Connects to the session the SSR page named (and joins as the user it
 * named), or to a fresh one when the page carries no `__lv` (no SSR).
 */
export const start = (options: { readonly mounts?: Registry | undefined } = {}): void => {
	const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
	const url = new URL(`${protocol}//${location.host}/live`)
	const session = window.__lv?.session
	if (session !== undefined) url.searchParams.set('session', session)
	new LiveClient(url.toString(), options.mounts ?? new Map()).start()
}
