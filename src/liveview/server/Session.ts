/**
 * An entity-scoped LiveView session: the host, the mount, the crash-restart
 * budget and the edge-validated event dispatch. The session knows nothing
 * about connections — the entity handler (liveview-entity.ts) decides how
 * frames reach a client; here they only exist as the host's own commit path.
 *
 * Lifetime: the caller's scope. The entity behaviour builds the session in
 * the entity's handler scope and registers `close` as a finalizer, so the
 * entity idling out closes the mount.
 */
import { Cause, Effect, Exit, Layer, Result, Scope } from "effect"
import * as RateLimiter from "effect/persistence/RateLimiter"
import type { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import * as Ui from "effect/ui"
import {
  makeLiveHost,
  type LiveHost,
  type LiveNode,
  type UnsequencedFrame
} from "./Host.ts"

export type { UnsequencedFrame }
import { decodePayload } from "./Payload.ts"

export interface SessionEvent {
  readonly target: number
  readonly event: string
  readonly payload: unknown
}

export interface Session {
  readonly host: LiveHost
  /** Edge-validates and dispatches one client event; restarts on root crash. */
  readonly dispatch: (message: SessionEvent) => void
  /** Commit generation, for the SSR page's `__lv.gen` and Join matching. */
  readonly generation: () => number
  /** The current tree, for the serializer and the journal snapshot. */
  readonly roots: () => ReadonlyArray<LiveNode>
  /** `[node id, preventDefault record]` for the page's `__lv.events`. */
  readonly eventsTable: () => ReadonlyArray<
    readonly [number, Readonly<Record<string, boolean>>]
  >
  /** Resolves on the first committed frame, for the SSR paint wait. */
  readonly firstFrame: Promise<void>
  /**
   * Observes every frame the session emits, before sequencing: the entity
   * behaviour numbers them into the journal and the live queue.
   */
  readonly setOnFrame: (fn: (frame: UnsequencedFrame) => void) => void
  /** Called when the restart budget is exhausted; the entity ends the session. */
  readonly setOnFatal: (fn: () => void) => void
  /**
   * Gives the mounted root new props without remounting: per-connection values
   * (identity) reach the component here, and the resulting ops commit through
   * the normal frame path. A no-op before the mount exists or after a crash.
   */
  readonly setProps: (props: unknown) => void
  /** Interrupts the mount fiber: the tree, its queries and Layers unwind. */
  readonly close: Effect.Effect<void>
}

export const makeSession = (options: {
  // The session runtime is generic; a component with service requirements
  // must come pre-provided (Component.provide), as the demo's does. The
  // cast inside is the erasure boundary.
  readonly component: Component.Any
  readonly props: unknown
  /** Services every mount shares, such as one RoomHub across sessions. A
   * plain Layer value would be rebuilt per session, so pass a Layer.succeed
   * built from a single instance. */
  readonly layer?: Layer.Layer<any> | undefined
}): Effect.Effect<Session> =>
  Effect.gen(function* () {
    // Frames flow to the session's own emit; the entity behaviour wraps it
    // (sequence numbers, journal, live queue) — the session is wireless.
    let onFrame: ((frame: UnsequencedFrame) => void) | undefined
    // Resolves on the first committed frame, so an SSR paint knows the mount
    // has rendered.
    let firstFrameResolve: (() => void) | undefined
    const firstFrame = new Promise<void>((resolve) => {
      firstFrameResolve = resolve
    })
    const emit = (frame: UnsequencedFrame): void => {
      firstFrameResolve?.()
      firstFrameResolve = undefined
      onFrame?.(frame)
    }
    const host = makeLiveHost((frame) => emit(frame))

    // The restart budget: three crashes per sixty-second window, then fatal.
    // Effect's RateLimiter owns the window; the limiter is per session, so
    // the fixed-window counter survives restarts and dies with the session.
    const limiter = yield* Effect.provide(
      RateLimiter.make,
      RateLimiter.layerStoreMemory
    )
    let onFatal: (() => void) | undefined
    const fatal = (): void => {
      onFatal?.()
      emit({ type: "error", fatal: true })
      void Effect.runPromise(Scope.close(currentScope, Exit.void))
    }

    let currentScope: Scope.Closeable = yield* Scope.make()
    // Captured for the crash check below; the mount fiber never completes.
    let root: Ui.Renderer.Root<any, any, any> | undefined
    // Props outlive a mount: identity set over a connection must survive a
    // crash restart, and a set before the mount exists must land with it.
    let currentProps: unknown = options.props
    let propsPending = false

    const mount = (): Effect.Effect<void> =>
      Effect.gen(function* () {
        const nextScope = yield* Scope.make()
        currentScope = nextScope
        const task = Effect.gen(function* () {
          root = yield* Ui.Renderer.mount(
            options.component as unknown as Parameters<
              typeof Ui.Renderer.mount
            >[0],
            // The props boundary: the session runtime is generic over the
            // component, so the props cross as unknown.
            currentProps as never,
            host.container
          ).pipe(
            Effect.provide(
              options.layer === undefined
                ? Layer.mergeAll(Ui.Renderer.layer(host.host), htmlHostStub)
                : Layer.mergeAll(
                  Ui.Renderer.layer(host.host),
                  htmlHostStub,
                  options.layer
                )
            )
          )
          if (propsPending) {
            propsPending = false
            root.setProps(currentProps)
          }
          // Hold the mount's Scope open until the session closes.
          yield* Effect.never
        }).pipe(
          // A detached fiber's defect would vanish; log it. An interrupt is
          // the normal end of a mount (session close or restart).
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)
              ? Effect.void
              : Effect.logError("mount fiber exited:", exit.cause)
          ),
          Effect.scoped,
          // Erasure boundary, as on makeSession: the leftover mount
          // requirements are provided inside, and the generic V cannot
          // prove it.
          (effect) => effect as Effect.Effect<void>
        )
        yield* Effect.forkIn(task, nextScope)
      })

    yield* mount()

    const restart = (): void => {
      void Effect.runPromise(
        Effect.matchEffect(
          limiter.consume({
            window: "60 seconds",
            limit: 3,
            key: "crash",
            onExceeded: "fail"
          }),
          {
            onSuccess: () =>
              Effect.gen(function* () {
                // The old ids leave the map; the counter keeps climbing, so
                // a late event from the dead tree resolves to nothing.
                host.dropTree()
                root = undefined
                emit({ type: "reset", reason: "crashed" })
                yield* Scope.close(currentScope, Exit.void)
                yield* mount()
              }),
            onFailure: () => Effect.sync(fatal)
          }
        )
      ).catch((error: unknown) => console.error("restart failed:", error))
    }

    return {
      host,
      dispatch: (message: SessionEvent) => {
        // The client is untrusted, and a payload with the wrong shape otherwise
        // reaches a handler that reads an absent field and silently does
        // nothing (or throws and kills the root). Reject it at the edge.
        const decoded = decodePayload(message.event, message.payload)
        if (Result.isFailure(decoded)) {
          console.warn(
            `[liveview] rejected ${message.event} payload: ${decoded.failure.message}`
          )
          return
        }
        host.dispatchAt(message.target, message.event, decoded.success)
        // A root-level handler failure leaves the tree dead and the mount
        // fallback unrendered; Root.model() is `undefined` after a crash.
        // Restart the mount on the same host instead of leaving a zombie.
        if (root !== undefined && root.model() === undefined) {
          restart()
        }
      },
      generation: () => host.generation(),
      roots: () => host.roots,
      eventsTable: () => host.eventsTable(),
      setOnFrame: (fn: (frame: UnsequencedFrame) => void) => {
        onFrame = fn
      },
      firstFrame,
      setOnFatal: (fn: () => void) => {
        onFatal = fn
      },
      setProps: (props: unknown) => {
        currentProps = props
        if (root === undefined) propsPending = true
        else root.setProps(props)
      },
      close: Effect.suspend(() => Scope.close(currentScope, Exit.void))
    }
    // Erasure boundary: the mount's Renderer|HostOf<V> requirements are
    // provided above; a component's own service requirements must come
    // pre-provided (Component.provide), so R is cast away here, not in
    // consumer code.
  }) as unknown as Effect.Effect<Session>

/** Element-interaction commands the client performs; forwarded later. */
const htmlHostStub = Layer.succeed(
  Html.Host,
  Html.Host.of({
    focus: () => unforwarded("focus"),
    blur: () => unforwarded("blur"),
    scrollIntoView: () => unforwarded("scrollIntoView"),
    measure: () => unforwarded("measure"),
    select: () => unforwarded("select"),
    requestSubmit: () => unforwarded("requestSubmit"),
    showPicker: () => unforwarded("showPicker")
  })
)

const unforwarded = (command: string): never => {
  throw new Error(
    `Html.Host.${command} is not forwarded over the LiveView wire in v0. ` +
      `Either avoid it in the demo, or implement the forwarding op (spec §2.2).`
  )
}
