export interface PageViewsOptions {
    /** The URL the beacon posts to, such as `/api/page-view`. */
    readonly endpoint: string;
    /** The sessionStorage key that holds the visit id for this tab's session. */
    readonly visitIdKey: string;
    /** The path the page shows when tracking starts. */
    readonly path: string;
    /**
     * Turns a same-origin referrer's pathname into the `previous_path` label
     * for the first record. Defaults to dropping it (`''`), so dynamic route
     * segments are never logged unless the app opts in.
     */
    readonly referrerPath?: ((pathname: string) => string) | undefined;
}
export interface PageViews {
    /** Reports the path the page now shows. A changed path ends the previous page's record. */
    readonly navigate: (path: string) => void;
    /** Removes the page and visibility listeners. */
    readonly stop: () => void;
}
/** One page being timed. `previousPath` and `referrerHost` describe how the visitor arrived. */
export interface ActivePage {
    readonly path: string;
    readonly previousPath: string;
    readonly startedAt: number;
    readonly referrerHost: string;
}
/**
 * Starts timing the page at `options.path`. It sends one record for each page
 * the visitor leaves, and one for the current page when the tab hides. Returns
 * a no-op tracker when the visitor opts out or sessionStorage is unavailable.
 */
export declare function startPageViews(options: PageViewsOptions): PageViews;
/**
 * The beacon body. Its keys are the log fields the Page views dashboard reads;
 * a rename here breaks that dashboard.
 */
export declare function pageViewPayload(page: ActivePage, visitId: string, now: number): {
    path: string;
    previous_path: string;
    time_on_page_ms: number;
    visit_id: string;
    referrer_host: string;
};
/**
 * Splits the referrer into a same-site label or the host of an external one.
 * A same-origin referrer's path is dropped unless `referrerPath` maps it, so
 * dynamic segments are never logged by default. An opaque origin (`'null'`)
 * never counts as same-origin and never calls `referrerPath`; if it has a
 * host (such as `android-app://`), that host is kept as an external referrer.
 * A referrer that is not a URL gives empty fields.
 */
export declare function initialReferrer(referrer: string, origin: string, referrerPath?: (pathname: string) => string): {
    path: string;
    host: string;
};
