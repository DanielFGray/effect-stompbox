# Page views

A page-view beacon: the browser reports each page a visitor leaves and how long
it was shown, and the server logs one `page_view` record per human page view.

## Server (`/pageviews/server`)

`pageViewRoute(path)` is a router layer that accepts `POST <path>` with a JSON
body. The body is validated by a schema; an invalid body is discarded, not
answered as an error, because beacon payloads are cut off when a tab closes.
Every outcome answers 204.

A request whose user agent `isbot` recognises is answered and not logged.
The record's field names are the log contract the Page views dashboard reads;
a rename breaks the dashboard. The source defines them.

## Client (`/pageviews/client`)

The client has no framework dependency. A UI starts the tracker once, calls
its `navigate` on each route change, and calls its `stop` on unmount.

- The visit id is a UUID in sessionStorage under `visitIdKey`, so it lasts for
  one tab session.
- A visitor with Global Privacy Control or Do Not Track gets a no-op tracker
  at start. A visitor who opts out later stops reporting at the next send.
- Each page yields at most one record per visible interval. The first of
  `pagehide` or a hidden `visibilitychange` sends it; the other adds nothing,
  in either order. Navigating while hidden does not resend the hidden page.
- Returning to a visible tab restarts the timer, so time hidden is not counted,
  and the next hide sends a new record for the resumed interval.
- Beacons go by `navigator.sendBeacon` with an `application/json` Blob.

The external referrer is reduced to its host. A same-origin referrer's path is
dropped by default unless `referrerPath` maps it to a label, so no full URL or
dynamic route segment is logged.
