import { Context, Effect, Layer, Option, Schema } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
import { c1, c2, Finding, roleContract, sessionLogin } from '../checker/index.js';
import { toDatabaseError } from '../db/ToDatabaseError.js';
import { Features, versionsBehind } from '../delivery/index.js';
import { ApiPool } from './Pools.js';
/**
 * The current request's session id, or none for an anonymous request. The
 * auth implementation provides it per request (ADR 0004); `Visitor.run` reads
 * it and binds it to `my.session_id` for `current_user_id()`.
 */
export class RequestSession extends Context.Service()('@danielfgray/stompbox/visitor/RequestSession') {
}
/**
 * Extra transaction-local settings for one request, by name, bound by
 * `Visitor.run` after the role and `my.session_id` (for example
 * `dfgcodes.headers`). An app provides it next to `RequestSession`; the
 * default is empty, so an app with no extra settings provides nothing.
 *
 * `Visitor.run` reads the record once, when the request starts, so a later
 * change to a mutable record reaches neither the name check nor the
 * transaction.
 *
 * A name must contain a dot, as PostgreSQL requires of a custom setting (a
 * setting name ignores case), and may not be `role` or `my.session_id`, which
 * `Visitor.run` binds itself. A bad name is a defect in `run`, not an error in
 * its channel: the name is a constant the app chose, not request input, and
 * every request would fail the same way, so the defect surfaces the mistake
 * instead of making each caller handle it.
 */
export const RequestSettings = Context.Reference('@danielfgray/stompbox/visitor/RequestSettings', { defaultValue: () => ({}) });
/**
 * The request's transaction, as the visitor role. Only `Visitor.run` provides
 * it, so code that queries as the visitor cannot run outside a request: it
 * does not compile. Request code queries through `visitorDb`, or through
 * `sql` for a statement Kysely cannot build.
 *
 * A service method that queries as the visitor requires it from its caller,
 * the way a handler requires the request: it exists only per request.
 *
 * @effect-leakable-service
 */
export class VisitorTransaction extends Context.Service()('@danielfgray/stompbox/visitor/VisitorTransaction') {
}
/** The database's roles do not meet the role contract; the server does not start. */
export class StartupCheckFailed extends Schema.TaggedError()('StartupCheckFailed', { findings: Schema.Array(Finding) }) {
    /** Every finding on its own line, so a failed start says why in the log. */
    get message() {
        return `the database fails its startup checks:\n${this.findings
            .map((finding) => finding.message)
            .join('\n')}`;
    }
}
/** A defect: `Visitor.run` was called inside `Visitor.run`. */
export class NestedVisitorRun extends Schema.TaggedError()('NestedVisitorRun', {}) {
}
/** Why `Visitor.run` refuses a `RequestSettings` name. */
const SettingProblem = Schema.Literals(['reserved', 'no dot']);
/** A defect: a `RequestSettings` name `Visitor.run` refuses to bind. */
export class InvalidRequestSetting extends Schema.TaggedError()('InvalidRequestSetting', {
    setting: Schema.String,
    problem: SettingProblem,
}) {
}
/**
 * Runs request code as the visitor role. Building the layer checks the role
 * contract (checks C1 and C2, and that the API pool logs in as the API login)
 * and that no feature in `Features` is behind its latest migration, and fails
 * with `StartupCheckFailed` otherwise.
 */
export class Visitor extends Context.Service()('@danielfgray/stompbox/visitor/Visitor') {
    static layer = Layer.effect(this, Effect.gen(function* () {
        const api = yield* ApiPool;
        const roles = yield* startupCheck.pipe(Effect.provideService(SqlClient, api));
        const run = (effect) => Effect.gen(function* () {
            // An open transaction on the API pool means a request is already running;
            // `afterCommit` callbacks run without it, so they may start a new one.
            if (Option.isSome(yield* Effect.serviceOption(api.transactionService)))
                return yield* Effect.die(new NestedVisitorRun());
            const session = yield* RequestSession;
            // Read the record once: the name check and the statement must see
            // the same entries, even if the app changes the record while this
            // request waits for a connection.
            const settings = Object.entries(yield* RequestSettings);
            return yield* Option.match(Option.firstSomeOf(settings.map(([name]) => invalidSetting(name))), {
                onNone: () => api
                    .withTransaction(Effect.gen(function* () {
                    yield* api `select ${api.csv([
                        api `set_config('role', ${roles.visitor}, true)`,
                        api `set_config('my.session_id', ${Option.getOrElse(session, () => '')}, true)`,
                        ...settings.map(([name, value]) => api `set_config(${name}, ${value}, true)`),
                    ])}`;
                    return yield* effect.pipe(Effect.provideService(VisitorTransaction, { sql: api }));
                }))
                    .pipe(toDatabaseError),
                onSome: (error) => Effect.die(error),
            });
        });
        const features = yield* Features;
        const behind = yield* run(Effect.flatMap(VisitorTransaction, ({ sql }) => versionsBehind(features).pipe(Effect.provideService(SqlClient, sql)))).pipe(Effect.provideService(RequestSession, Option.none()));
        if (behind.length > 0)
            return yield* new StartupCheckFailed({ findings: behind });
        return { run };
    }));
}
/** The names `Visitor.run` binds itself. PostgreSQL setting names ignore case. */
const RESERVED_SETTINGS = new Set(['role', 'my.session_id']);
/** The defect for a refused `RequestSettings` name, or none when `Visitor.run` accepts it. */
const invalidSetting = (name) => RESERVED_SETTINGS.has(name.toLowerCase())
    ? Option.some(new InvalidRequestSetting({ setting: name, problem: 'reserved' }))
    : name.includes('.')
        ? Option.none()
        : Option.some(new InvalidRequestSetting({ setting: name, problem: 'no dot' }));
/** Checks the role contract with the API pool and returns the roles requests use. */
const startupCheck = Effect.gen(function* () {
    const roles = yield* roleContract;
    const [api, visitorFindings, session] = yield* Effect.all([
        c1(roles),
        c2(roles),
        sessionLogin(roles),
    ]);
    // C1 already checks `session_user` when it reaches the visitor role, so the
    // startup check's own check adds only what the catalog check cannot see.
    const errors = dedupe([...api, ...visitorFindings, ...session]).filter((f) => f.level === 'error');
    if (errors.length > 0)
        return yield* new StartupCheckFailed({ findings: errors });
    return roles;
});
/** Findings with the same check, object and problem are one, whichever pool found them. */
const dedupe = (findings) => Array.from(new Map(findings.map((finding) => [
    `${finding.check}\u0000${finding.object}\u0000${finding.problem}`,
    finding,
])).values());
