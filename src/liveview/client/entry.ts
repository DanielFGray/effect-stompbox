/**
 * The browser entry, shared by every host: connects to the session the SSR
 * page named (and joins as the user it named), or a fresh one when the page
 * carries no `__lv` (no SSR).
 */
import { LiveClient } from './Applier.ts'

const lv = (
	window as {
		readonly __lv?: { readonly session?: string }
	}
).__lv

const url = new URL(`ws://${location.host}/live`)
if (lv?.session !== undefined) url.searchParams.set('session', lv.session)

new LiveClient(url.toString()).start()
