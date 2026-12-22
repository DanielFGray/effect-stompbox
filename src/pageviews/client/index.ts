// Framework-free: this module imports no framework and no `effect`, so an
// Effect UI app and a React app can install the same tracker.

export interface PageViewsOptions {
	/** The URL the beacon posts to, such as `/api/page-view`. */
	readonly endpoint: string
	/** The sessionStorage key that holds the visit id for this tab's session. */
	readonly visitIdKey: string
	/** The path the page shows when tracking starts. */
	readonly path: string
	/**
	 * Turns a same-origin referrer's pathname into the `previous_path` label
	 * for the first record. Defaults to dropping it (`''`), so dynamic route
	 * segments are never logged unless the app opts in.
	 */
	readonly referrerPath?: ((pathname: string) => string) | undefined
}

export interface PageViews {
	/** Reports the path the page now shows. A changed path ends the previous page's record. */
	readonly navigate: (path: string) => void
	/** Removes the page and visibility listeners. */
	readonly stop: () => void
}

/** One page being timed. `previousPath` and `referrerHost` describe how the visitor arrived. */
export interface ActivePage {
	readonly path: string
	readonly previousPath: string
	readonly startedAt: number
	readonly referrerHost: string
}

/**
 * Starts timing the page at `options.path`. It sends one record for each page
 * the visitor leaves, and one for the current page when the tab hides. Returns
 * a no-op tracker when the visitor opts out or sessionStorage is unavailable.
 */
export function startPageViews(options: PageViewsOptions): PageViews {
	const visitId = trackingAllowed() ? getVisitId(options.visitIdKey) : null
	if (!visitId) return { navigate() {}, stop() {} }

	const referrer = initialReferrer(
		document.referrer,
		window.location.origin,
		options.referrerPath,
	)
	let active: ActivePage = {
		path: options.path,
		previousPath: referrer.path,
		startedAt: performance.now(),
		referrerHost: referrer.host,
	}
	// A browser can fire both pagehide and a hidden visibilitychange for one
	// departure, and a route change can follow a hide. The flag keeps each
	// page's interval to one record; it clears when the timer restarts.
	let reported = false

	const send = () => {
		// Checked at each send, so a visitor who opts out mid-visit stops reporting.
		if (reported || !trackingAllowed()) return
		reported = true
		sendPageView(options.endpoint, pageViewPayload(active, visitId, performance.now()))
	}

	const onPageHide = () => send()
	const onVisibilityChange = () => {
		if (document.visibilityState === 'hidden') {
			send()
		} else {
			active = { ...active, startedAt: performance.now() }
			reported = false
		}
	}

	window.addEventListener('pagehide', onPageHide)
	document.addEventListener('visibilitychange', onVisibilityChange)

	return {
		navigate(path) {
			if (path === active.path) return
			send()
			active = {
				path,
				previousPath: active.path,
				startedAt: performance.now(),
				referrerHost: '',
			}
			reported = false
		},
		stop() {
			window.removeEventListener('pagehide', onPageHide)
			document.removeEventListener('visibilitychange', onVisibilityChange)
		},
	}
}

/**
 * The beacon body. Its keys are the log fields the Page views dashboard reads;
 * a rename here breaks that dashboard.
 */
export function pageViewPayload(page: ActivePage, visitId: string, now: number) {
	return {
		path: page.path,
		previous_path: page.previousPath,
		time_on_page_ms: Math.max(0, Math.round(now - page.startedAt)),
		visit_id: visitId,
		referrer_host: page.referrerHost,
	}
}

/**
 * Splits the referrer into a same-site label or the host of an external one.
 * A same-origin referrer's path is dropped unless `referrerPath` maps it, so
 * dynamic segments are never logged by default. An opaque origin (`'null'`)
 * never counts as same-origin and never calls `referrerPath`; if it has a
 * host (such as `android-app://`), that host is kept as an external referrer.
 * A referrer that is not a URL gives empty fields.
 */
export function initialReferrer(
	referrer: string,
	origin: string,
	referrerPath?: (pathname: string) => string,
) {
	const url = parseUrl(referrer)
	if (!url) return { path: '', host: '' }
	if (url.origin !== 'null' && url.origin === origin) {
		return { path: referrerPath ? referrerPath(url.pathname) : '', host: '' }
	}
	return { path: '', host: url.host }
}

function parseUrl(value: string) {
	if (!value) return null
	try {
		return new URL(value)
	} catch {
		return null
	}
}

function trackingAllowed() {
	const hasGlobalPrivacyControl =
		'globalPrivacyControl' in navigator && navigator.globalPrivacyControl === true
	return !hasGlobalPrivacyControl && navigator.doNotTrack !== '1'
}

function getVisitId(key: string) {
	try {
		const stored = sessionStorage.getItem(key)
		if (stored) return stored
		const visitId = crypto.randomUUID()
		sessionStorage.setItem(key, visitId)
		return visitId
	} catch {
		return null
	}
}

function sendPageView(endpoint: string, payload: object) {
	navigator.sendBeacon(
		endpoint,
		new Blob([JSON.stringify(payload)], { type: 'application/json' }),
	)
}
