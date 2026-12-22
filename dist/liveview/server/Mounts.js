/**
 * The server side of liveview mounts (docs/liveview/client-hooks.md §4, §5):
 * the stand-in Effect UI runs in place of each mount body, the args and acks
 * each commit sends, and the routing of results arriving from the browser.
 *
 * The body never runs here. The stand-in tells the client to start it, feeds
 * results the client sends back into the component, and tells the client
 * when the mount ends.
 */
import { Effect, Queue, Result } from 'effect';
export const makeMountTable = (options) => {
    const { registry, record, flushSoon } = options;
    let nextMid = 0;
    const instances = new Map();
    const runsMounts = (mount, send) => {
        let mid;
        return Effect.gen(function* () {
            const definition = registry.get(mount.mount.name);
            if (definition === undefined) {
                return yield* Effect.die(new Error(`The mount ${mount.mount.name} is not in this liveview session's LiveMount registry`));
            }
            const inbox = yield* Queue.unbounded();
            const instance = {
                mid: ++nextMid,
                host: mount,
                definition,
                inbox,
                sent: mount.mount,
                received: 0,
                applied: 0,
                acked: 0,
            };
            mid = instance.mid;
            instances.set(instance.mid, instance);
            record(mountOp(instance));
            flushSoon();
            const receive = Effect.gen(function* () {
                const { seq, raw } = yield* Queue.take(inbox);
                const decoded = definition.result.decode(raw);
                if (Result.isSuccess(decoded))
                    yield* send(decoded.success);
                else
                    yield* Effect.logWarning(`rejected a ${definition.name} result`, decoded.failure);
                instance.applied = seq;
                // `send` applied the message; its render and commit run in a flush
                // the kernel scheduled on this scheduler. Yielding once puts this
                // check behind that flush, so an ack sent here is one no commit
                // carried: the result rendered nothing.
                yield* Effect.yieldNow;
                if (instance.acked < instance.applied) {
                    instance.acked = instance.applied;
                    record({ op: 'mountAck', mid: instance.mid, ack: instance.acked });
                    flushSoon();
                }
            });
            return yield* Effect.forever(receive);
        }).pipe(Effect.onExit(() => Effect.sync(() => {
            if (mid === undefined)
                return;
            instances.delete(mid);
            record({ op: 'unmount', mid });
            flushSoon();
        })));
    };
    const mountOp = (instance) => ({
        op: 'mount',
        mid: instance.mid,
        id: instance.host.node.id,
        name: instance.definition.name,
        args: encodeArgs(instance, instance.sent),
        seq: instance.received,
    });
    return {
        runsMounts,
        commit: () => {
            for (const instance of instances.values()) {
                const current = instance.host.mount;
                if (!instance.definition.args.equals(current.args, instance.sent.args)) {
                    instance.sent = current;
                    instance.acked = instance.applied;
                    record({
                        op: 'mountArgs',
                        mid: instance.mid,
                        ack: instance.acked,
                        args: encodeArgs(instance, current),
                    });
                }
                else if (instance.acked < instance.applied) {
                    instance.acked = instance.applied;
                    record({ op: 'mountAck', mid: instance.mid, ack: instance.acked });
                }
            }
        },
        result: (mid, seq, raw) => {
            const instance = instances.get(mid);
            if (instance === undefined)
                return 'no-instance';
            if (seq <= instance.received)
                return 'stale';
            instance.received = seq;
            Queue.offerUnsafe(instance.inbox, { seq, raw });
            return 'queued';
        },
        mountOps: (node) => [...instances.values()]
            .filter((instance) => instance.host.node === node)
            .map(mountOp),
        entries: () => [...instances.values()].map((instance) => [
            instance.mid,
            instance.host.node.id,
            instance.definition.name,
            encodeArgs(instance, instance.sent),
            instance.received,
        ]),
    };
};
/** Args are values the server's own view rendered, so failing to encode them
 * is a bug in the app's args Schema, not bad input: it is a defect. */
const encodeArgs = (instance, mount) => {
    const encoded = instance.definition.args.encode(mount.args);
    if (Result.isFailure(encoded)) {
        throw new Error(`The ${instance.definition.name} mount's args do not encode`, {
            cause: encoded.failure,
        });
    }
    return encoded.success;
};
