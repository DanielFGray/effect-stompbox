import { Effect, Schema } from 'effect';
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http';
import { isbot } from 'isbot';
import { browserFamily, deviceClass } from './userAgent.js';
// Field limits follow the client payload in `../client`. The schema is the
// only check on the body: a payload outside it is discarded, not answered.
const PageView = Schema.Struct({
    path: Schema.String.check(Schema.isMaxLength(512)),
    previous_path: Schema.String.check(Schema.isMaxLength(512)),
    time_on_page_ms: Schema.Natural,
    visit_id: Schema.String.check(Schema.isUUID()),
    referrer_host: Schema.String.check(Schema.isMaxLength(253)),
});
/**
 * Accepts one page view and logs it. The user agent is reduced to its device
 * and browser classes before logging; the raw string is never logged. Bots are
 * not logged. Every outcome answers 204, so a page never sees a failure.
 */
const recordPageView = Effect.gen(function* () {
    const pageView = yield* HttpServerRequest.schemaBodyJson(PageView);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const userAgent = request.headers['user-agent'] ?? '';
    if (!isbot(userAgent)) {
        yield* Effect.logInfo('Page view').pipe(Effect.annotateLogs({
            event: 'page_view',
            path: pageView.path,
            previous_path: pageView.previous_path,
            time_on_page_ms: pageView.time_on_page_ms,
            visit_id: pageView.visit_id,
            referrer_host: pageView.referrer_host,
            device_class: deviceClass(userAgent),
            browser_family: browserFamily(userAgent),
        }));
    }
    return HttpServerResponse.empty();
}).pipe(
// Beacon payloads can be cut off when a tab closes, so invalid telemetry is discarded.
Effect.orElseSucceed(() => HttpServerResponse.empty()));
/** The route that accepts page-view beacons at `path`, such as `/api/page-view`. */
export const pageViewRoute = (path) => HttpRouter.add('POST', path, recordPageView);
