/**
 * Wire payload schemas for the `html` vocabulary.
 *
 * The client is untrusted and on the far side of a JSON socket, so a payload is
 * decoded here before it reaches `dispatch`. The shapes mirror what the browser
 * host produces (`html/internal/payload.ts` upstream) and what
 * `src/client/payload.ts` sends, field for field — a narrower schema would strip
 * a field a handler reads, and a wider one would accept input the browser could
 * never produce.
 *
 * Files never cross. The client sends `files: []`, and these schemas omit the
 * field, so decoding strips it: a file cannot reach a handler even if a client
 * sends one. Handlers that need a file must use a browser-only path.
 */
import { Result, Schema } from "effect"

const Modifiers = {
  shift: Schema.Boolean,
  ctrl: Schema.Boolean,
  alt: Schema.Boolean,
  meta: Schema.Boolean
}

const Selection = {
  selectionStart: Schema.NullOr(Schema.Number),
  selectionEnd: Schema.NullOr(Schema.Number)
}

const Pointer = Schema.Struct({
  button: Schema.Number,
  x: Schema.Number,
  y: Schema.Number,
  ...Modifiers,
  pointerId: Schema.Number,
  pointerType: Schema.String
})

const Key = Schema.Struct({
  key: Schema.String,
  code: Schema.String,
  ...Modifiers,
  composing: Schema.Boolean,
  repeat: Schema.Boolean,
  editable: Schema.Boolean,
  ...Selection
})

/** `input`/`change` on a text control. `checked` is absent outside an `<input>`. */
const Control = Schema.Struct({
  value: Schema.String,
  checked: Schema.optional(Schema.Boolean),
  composing: Schema.Boolean,
  inputType: Schema.String,
  ...Selection
})

const Submit = Schema.Struct({
  fields: Schema.Record(Schema.String, Schema.String),
  entries: Schema.Array(Schema.Tuple([Schema.String, Schema.String]))
})

const Toggle = Schema.Struct({
  open: Schema.Boolean,
  newState: Schema.Literals(["open", "closed"]),
  oldState: Schema.Literals(["open", "closed"])
})

const byEvent: Readonly<Record<string, Schema.Codec<unknown, unknown>>> = {
  click: Pointer,
  dblclick: Pointer,
  contextmenu: Pointer,
  mousedown: Pointer,
  mouseup: Pointer,
  pointerdown: Pointer,
  pointermove: Pointer,
  pointerup: Pointer,
  pointercancel: Pointer,
  pointerenter: Pointer,
  pointerleave: Pointer,
  keydown: Key,
  keyup: Key,
  input: Control,
  change: Control,
  compositionend: Schema.Struct({ value: Schema.String }),
  selectionchange: Schema.Struct(Selection),
  paste: Schema.Struct({ text: Schema.String }),
  submit: Submit,
  toggle: Toggle,
  close: Schema.Struct({ returnValue: Schema.String }),
  cancel: Schema.Struct({ cancelable: Schema.Boolean }),
  scroll: Schema.Struct({ top: Schema.Number, left: Schema.Number }),
  focus: Schema.Struct({ focusVisible: Schema.Boolean }),
  blur: Schema.Struct({ disabled: Schema.optional(Schema.Boolean) }),
  focusin: Schema.Struct({ within: Schema.Boolean }),
  focusout: Schema.Struct({
    within: Schema.Boolean,
    disabled: Schema.optional(Schema.Boolean)
  })
}

/** An event the vocabulary has no shape for carries `{}`. */
const Anything: Schema.Codec<unknown, unknown> = Schema.Record(
  Schema.String,
  Schema.Unknown
)

export const schemaFor = (event: string): Schema.Codec<unknown, unknown> =>
  byEvent[event] ?? Anything

export class EventPayloadError extends Schema.TaggedError<EventPayloadError>()(
  "EventPayloadError",
  {
    event: Schema.String,
    message: Schema.String
  }
) {}

/**
 * Decodes a payload for `event`, or fails with `EventPayloadError`.
 *
 * `Result`, not `Effect`: the socket edge is synchronous and has no services, so
 * a `Result` keeps the rejection where the decision is made.
 */
export const decodePayload = (
  event: string,
  payload: unknown
): Result.Result<unknown, EventPayloadError> =>
  Result.mapError(
    Schema.decodeUnknownResult(schemaFor(event))(payload),
    (issue) =>
      new EventPayloadError({
        event,
        // `SchemaError` prints the failing path, which is what a log needs.
        message: String(issue)
      })
  )
