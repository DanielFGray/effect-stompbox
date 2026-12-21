import { BunServices } from '@effect/platform-bun';
import { Context, Effect, Layer, Schema, type Scope } from 'effect';
import * as Digest from 'effect/crypto/Digest';
import type * as HttpApi from 'effect/http-api/HttpApi';
import * as HttpApiClient from 'effect/http-api/HttpApiClient';
import type * as HttpApiGroup from 'effect/http-api/HttpApiGroup';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import type * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as HttpRouter from 'effect/http/HttpRouter';
import { SqlClient } from 'effect/sql/SqlClient';
import { Finding } from '../checker/index.ts';
import { OwnerPool } from '../visitor/index.ts';
declare const TestApp_base: Context.ServiceClass<TestApp, "@danielfgray/stompbox/testing/TestApp", {
    /**
     * Sends one request to the app in process and returns its response. An
     * error or defect in the app becomes a response, as a server would send.
     */
    readonly send: (request: HttpClientRequest.HttpClientRequest) => Effect.Effect<HttpClientResponse.HttpClientResponse>;
}>;
/**
 * An app running in process on a test database. `TestApp.layer` builds it;
 * `TestApp.client` gives a typed client that acts as one browser.
 */
export declare class TestApp extends TestApp_base {
    /**
     * Resets the test database, runs `install`, runs the checker, then builds
     * `app` (an `HttpApiBuilder.layer` with its handlers and database layers)
     * behind an in-process router.
     *
     * - Reset refuses a database whose name does not end in `_test`
     *   (`NotATestDatabase`), then drops every schema the owner role owns
     *   except `public`. Extensions the host created stay.
     * - `install` runs on the owner pool after the reset and before the
     *   checks, so it starts from an empty database and the checks see the
     *   schema it made. An app on stompbox delivery passes `deliver(features)`.
     *   An app on graphile-migrate runs its committed migrations instead:
     *
     *   ```ts
     *   TestApp.layer(app, {
     *     install: Effect.gen(function* () {
     *       const sql = yield* SqlClient
     *       for (const statement of committedMigrationStatements) {
     *         yield* sql.unsafe(statement)
     *       }
     *     }),
     *     surface,
     *   })
     *   ```
     * - The checks are C1 to C8, with `surface` as the visitor surface the
     *   app approves for C3 (one line per object, as `visitorReach` prints
     *   it). Any error fails the layer with `TestDatabaseUnsafe`.
     *
     * `install`'s error and requirement types join the layer's, so a failure
     * or a missing service is visible to the caller of `TestApp.layer`.
     *
     * The layer also provides the owner pool, for tests that read what a
     * request left in the database.
     */
    static layer<A, E, R, InstallE, InstallR>(app: Layer.Layer<A, E, R>, options: {
        readonly install: Effect.Effect<void, InstallE, SqlClient | InstallR>;
        readonly surface: ReadonlyArray<string>;
    }): Layer.Layer<OwnerPool | TestApp, E | InstallE | import("effect/Config").ConfigError | import("effect/Cause").NoSuchElementError | NotATestDatabase | import("../checker/Roles.ts").RoleMissing | Schema.SchemaError | import("effect/sql/SqlError").SqlError | TestDatabaseUnsafe, Exclude<Exclude<Exclude<Exclude<InstallR, SqlClient>, Scope.Scope>, OwnerPool>, Digest.Digest | BunServices.BunServices> | Exclude<Exclude<Exclude<Exclude<HttpRouter.HttpRouter, A | HttpRouter.HttpRouter>, never>, OwnerPool>, Digest.Digest | BunServices.BunServices> | Exclude<Exclude<Exclude<Exclude<Exclude<R, import("effect/FileSystem").FileSystem | import("effect/http/Etag").Generator | import("effect/http/HttpPlatform").HttpPlatform | import("effect/Path").Path>, HttpRouter.HttpRouter>, never>, OwnerPool>, Digest.Digest | BunServices.BunServices>>;
    /**
     * A typed client for `api` with its own cookie jar, so each call gives
     * one browser. Requests go to the app in process; nothing listens on a
     * port. A defect in the app reaches the client as a 500 response.
     */
    static client<ApiId extends string, Groups extends HttpApiGroup.Constraint>(api: HttpApi.HttpApi<ApiId, Groups>): Effect.Effect<import("effect/Types").Simplify<{ readonly [Group in Extract<Groups, {
        readonly topLevel: false;
    }> as HttpApiGroup.Identifier<Group>]: HttpApiClient.Client.GroupByEndpoint<Group, never, never>; } & HttpApiClient.Client.TopLevelMethods<Groups, never, never>>, never, TestApp | import("effect/http-api/HttpApiMiddleware").MiddlewareClient<import("effect/http-api/HttpApiEndpoint").Middleware<HttpApiGroup.Endpoints<Groups>>>>;
}
declare const NotATestDatabase_base: Schema.Class<NotATestDatabase, Schema.TaggedStruct<"NotATestDatabase", {
    readonly database: Schema.String;
}>, import("effect/Cause").YieldableError & {
    readonly brand: unique symbol;
}>;
/** The test database's name does not end in `_test`, so `TestApp` does not reset it. */
export declare class NotATestDatabase extends NotATestDatabase_base {
}
declare const TestDatabaseUnsafe_base: Schema.Class<TestDatabaseUnsafe, Schema.TaggedStruct<"TestDatabaseUnsafe", {
    readonly findings: Schema.$Array<typeof Finding>;
}>, import("effect/Cause").YieldableError & {
    readonly brand: unique symbol;
}>;
/** The checker found errors in the delivered database. */
export declare class TestDatabaseUnsafe extends TestDatabaseUnsafe_base {
    /** Every finding on its own line, so a failed test says why in the log. */
    get message(): string;
}
export {};
