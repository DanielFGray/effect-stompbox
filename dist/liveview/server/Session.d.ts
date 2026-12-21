/**
 * An entity-scoped LiveView session: the host, the mount, the crash-restart
 * budget and the edge-validated event dispatch. The session knows nothing
 * about connections — the entity handler (Entity.ts) decides how
 * frames reach a client; here they only exist as the host's own commit path.
 *
 * Lifetime: the caller's scope. The entity behaviour builds the session in
 * the entity's handler scope and registers `close` as a finalizer, so the
 * entity idling out closes the mount.
 */
import { Effect, Layer } from 'effect';
import type { Component } from 'effect/ui';
import { Html } from 'effect/ui/html';
import type { Registry } from '../LiveMount.ts';
import { type LiveHost, type LiveNode, type UnsequencedFrame } from './Host.ts';
export type { UnsequencedFrame };
/**
 * A root the LiveView can mount: an html component with no service
 * requirements left. The app provides the component's services with
 * `Component.provide`, so a missing one is a type error at the app. Model,
 * messages, events and props stay the component's own business: the session
 * only forwards DOM events and props to it.
 */
export type LiveComponent = Component.Members<string, any, any, any, any, never, Html.Elements, any>;
export interface SessionEvent {
    readonly target: number;
    readonly event: string;
    readonly payload: unknown;
}
/** A mount body's result, as the browser sent it. */
export interface SessionResult {
    readonly mid: number;
    readonly seq: number;
    readonly result: unknown;
}
export interface Session {
    readonly host: LiveHost;
    /** Edge-validates and dispatches one client event; restarts on root crash. */
    readonly dispatch: (message: SessionEvent) => void;
    /** Routes a mount result to its instance, which decodes it. */
    readonly result: (message: SessionResult) => void;
    /** Commit generation, for the SSR page's `__lv.gen` and Join matching. */
    readonly generation: () => number;
    /** The current tree, for the serializer and the journal snapshot. */
    readonly roots: () => ReadonlyArray<LiveNode>;
    /** `[node id, preventDefault record]` for the page's `__lv.events`. */
    readonly eventsTable: () => ReadonlyArray<readonly [number, Readonly<Record<string, boolean>>]>;
    /** Resolves on the first committed frame, for the SSR paint wait. */
    readonly firstFrame: Promise<void>;
    /**
     * Observes every frame the session emits, before sequencing: the entity
     * behaviour numbers them into the journal and the live queue.
     */
    readonly setOnFrame: (fn: (frame: UnsequencedFrame) => void) => void;
    /** Called when the restart budget is exhausted; the entity ends the session. */
    readonly setOnFatal: (fn: () => void) => void;
    /**
     * Gives the mounted root new props without remounting: per-connection values
     * (identity) reach the component here, and the resulting ops commit through
     * the normal frame path. A no-op before the mount exists or after a crash.
     */
    readonly setProps: (props: unknown) => void;
    /** Interrupts the mount fiber: the tree, its queries and Layers unwind. */
    readonly close: Effect.Effect<void>;
}
/**
 * Mounts a LiveView component with no transport: the session `Gateway.layer`
 * runs per connection, and a headless test harness. Frames reach `setOnFrame`;
 * events enter through `dispatch`. The mount lives until `close` or the end of
 * the caller's scope.
 */
export declare const makeSession: (options: {
    readonly component: LiveComponent;
    readonly props: unknown;
    /** Mount-level services, such as `Renderer.slowPhases`. */
    readonly layer?: Layer.Layer<never> | undefined;
    /** The mounts the component may use; a mount not listed is a defect. */
    readonly mounts?: Registry | undefined;
}) => Effect.Effect<{
    host: LiveHost;
    dispatch: (message: SessionEvent) => void;
    result: (message: SessionResult) => void;
    generation: () => number;
    roots: () => readonly LiveNode[];
    eventsTable: () => readonly (readonly [number, Readonly<Record<string, boolean>>])[];
    setOnFrame: (fn: (frame: UnsequencedFrame) => void) => void;
    firstFrame: Promise<void>;
    setOnFatal: (fn: () => void) => void;
    setProps: (props: unknown) => void;
    close: Effect.Effect<void, never, never>;
}, never, never>;
