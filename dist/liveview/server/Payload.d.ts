/**
 * Wire payload schemas for the `html` vocabulary.
 *
 * The client is untrusted and on the far side of a JSON socket, so a payload is
 * decoded here before it reaches `dispatch`. The shapes mirror what the browser
 * host produces (`html/internal/payload.ts` upstream) and what
 * `client/Payload.ts` sends, field for field — a narrower schema would strip
 * a field a handler reads, and a wider one would accept input the browser could
 * never produce.
 *
 * Files never cross. The client sends `files: []`, and these schemas omit the
 * field, so decoding strips it: a file cannot reach a handler even if a client
 * sends one. Handlers that need a file must use a browser-only path.
 */
import { Result, Schema } from 'effect';
export declare const schemaFor: (event: string) => Schema.Codec<unknown, unknown>;
declare const EventPayloadError_base: Schema.Class<EventPayloadError, Schema.TaggedStruct<"EventPayloadError", {
    readonly event: Schema.String;
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError & {
    readonly brand: unique symbol;
}>;
export declare class EventPayloadError extends EventPayloadError_base {
}
/**
 * Decodes a payload for `event`, or fails with `EventPayloadError`.
 *
 * `Result`, not `Effect`: the socket edge is synchronous and has no services, so
 * a `Result` keeps the rejection where the decision is made.
 */
export declare const decodePayload: (event: string, payload: unknown) => Result.Result<unknown, EventPayloadError>;
export {};
