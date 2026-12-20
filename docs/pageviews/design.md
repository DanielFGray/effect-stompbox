# Page views

A page-view beacon: the browser reports each page a visitor leaves and how long
it was shown, and the server logs one `page_view` record per human page view.

## Server (`/pageviews/server`)

`pageViewRoute(path)` is a router layer that accepts `POST <path>` with a JSON
body. The body is validated by a schema; an invalid body is discarded, not
answered as an error, because beacon payloads are cut off when a tab closes.
Every outcome answers 204.

A request whose user agent `isbot` recognises is answered and not logged.
The record's annotations are the log contract the Page views dashboard reads:
`event`, `path`, `previous_path`, `time_on_page_ms`, `visit_id`,
`referrer_host`, `device_class`, `browser_family`. Renaming one breaks the
dashboard.

## Client (`/pageviews/client`)

`startPageViews({ endpoint, visitIdKey, path })` returns `{ navigate, stop }`.
It has no framework dependency. A UI calls `navigate(path)` when its route
changes and `stop()` when it unmounts.

- The visit id is a UUID in sessionStorage under `visitIdKey`, so it lasts for
  one tab session.
- A visitor with Global Privacy Control or Do Not Track gets a no-op tracker.
  The check runs once, at start.
- A page is sent when the visitor leaves it, and once when the tab hides. A
  second `pagehide` after a hidden record adds nothing.
- Returning to a visible tab restarts the timer, so time hidden is not counted.
- Beacons go by `navigator.sendBeacon` with an `application/json` Blob.

The external referrer is reduced to its host, and a same-site referrer to its
path, so no full URL is logged.
