import { Config, Effect, Schema } from 'effect';
import { SqlClient } from 'effect/sql/SqlClient';
declare const RoleContract_base: Schema.Class<RoleContract, Schema.Struct<{
    readonly owner: Schema.String;
    readonly visitor: Schema.String;
}>, {
    readonly brand: unique symbol;
}>;
/**
 * The roles of the connected database (ADR 0002). The owner is the database's
 * owner, `pg_database.datdba`, and no name is derived from it. The visitor is
 * named by configuration, because the host decides what it calls its roles.
 */
export declare class RoleContract extends RoleContract_base {
}
declare const RoleMissing_base: Schema.Class<RoleMissing, Schema.TaggedStruct<"RoleMissing", {
    readonly role: Schema.String;
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError & {
    readonly brand: unique symbol;
}>;
/**
 * The visitor role named by `DATABASE_VISITOR` is absent from this database,
 * so the host did not provision the contract. Raised before any check runs:
 * Postgres rejects a privilege question about an unknown role name with an
 * error, not a false.
 */
export declare class RoleMissing extends RoleMissing_base {
}
/**
 * The roles of the connected database. `DATABASE_VISITOR` is required: the
 * visitor role's name belongs to the host, so the project never derives one.
 * The owner comes from the connected database. The API login is not looked up
 * by name anywhere; C1 and the startup check identify logins by privilege.
 */
export declare const roleContract: Effect.Effect<RoleContract, Config.ConfigError | import("effect/Cause").NoSuchElementError | RoleMissing | Schema.SchemaError | import("effect/sql/SqlError").SqlError, SqlClient>;
/**
 * C1: every login that can act as the visitor role acts only by switching to
 * it. It can switch (`SET`) without inheriting, cannot reach the owner role,
 * owns nothing, and holds no app privilege except through the visitor role.
 * `session_user` is one of those logins when the API pool connects with it.
 */
export declare const c1: (roles: RoleContract) => Effect.Effect<import("./Finding.ts").Finding[], Schema.SchemaError | import("effect/sql/SqlError").SqlError, SqlClient>;
/**
 * C1 for the pool's own login: the startup check applies the same rules to
 * `session_user`. A catalog check cannot find a login that is not a member of
 * the visitor role at all, so the API pool checks itself here.
 */
export declare const sessionLogin: (roles: RoleContract) => Effect.Effect<import("./Finding.ts").Finding[], Schema.SchemaError | import("effect/sql/SqlError").SqlError, SqlClient>;
/**
 * C2: the visitor role cannot log in, has no power beyond its grants, owns
 * nothing and is a member of no other role.
 */
export declare const c2: (roles: RoleContract) => Effect.Effect<import("./Finding.ts").Finding[], Schema.SchemaError | import("effect/sql/SqlError").SqlError, SqlClient>;
export {};
