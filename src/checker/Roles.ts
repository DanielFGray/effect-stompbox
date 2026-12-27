import { Config, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql/SqlClient'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { isAppObject } from './Catalog.ts'
import { findings } from './Finding.ts'

/**
 * The roles of the connected database (ADR 0002). The owner is the database's
 * owner, `pg_database.datdba`, and no name is derived from it. The visitor is
 * named by configuration, because the host decides what it calls its roles.
 */
export class RoleContract extends Schema.Class<
	RoleContract,
	{ readonly brand: unique symbol }
>('RoleContract')({
	owner: Schema.String,
	visitor: Schema.String,
}) {}

/**
 * The visitor role named by `DATABASE_VISITOR` is absent from this database,
 * so the host did not provision the contract. Raised before any check runs:
 * Postgres rejects a privilege question about an unknown role name with an
 * error, not a false.
 */
export class RoleMissing extends Schema.TaggedError<
	RoleMissing,
	{ readonly brand: unique symbol }
>()('RoleMissing', {
	role: Schema.String,
	message: Schema.String,
}) {}

/**
 * The roles of the connected database. `DATABASE_VISITOR` is required: the
 * visitor role's name belongs to the host, so the project never derives one.
 * The owner comes from the connected database. The API login is not looked up
 * by name anywhere; C1 and the startup check identify logins by privilege.
 */
export const roleContract = Effect.gen(function* () {
	const sql = yield* SqlClient
	const visitor = yield* Config.String('DATABASE_VISITOR')
	const derived = yield* SqlSchema.findOne({
		Request: Schema.Void,
		Result: Schema.Struct({ owner: Schema.String }),
		execute: () => sql`
      select o.rolname as owner
      from pg_database d join pg_roles o on o.oid = d.datdba
      where d.datname = current_database()`,
	})(undefined)
	const contract = new RoleContract({ owner: derived.owner, visitor })
	const present = yield* SqlSchema.findOne({
		Request: Schema.String,
		Result: Schema.Struct({ present: Schema.Boolean }),
		execute: (name) => sql`select to_regrole(${name}) is not null as present`,
	})(contract.visitor)
	if (!present.present) {
		return yield* new RoleMissing({
			role: contract.visitor,
			message: `visitor role "${contract.visitor}" (named by DATABASE_VISITOR) does not exist in this database`,
		})
	}
	return contract
})

/**
 * C1: every login that can act as the visitor role acts only by switching to
 * it. It can switch (`SET`) without inheriting, cannot reach the owner role,
 * owns nothing, and holds no app privilege except through the visitor role.
 * `session_user` is one of those logins when the API pool connects with it.
 */
export const c1 = Effect.fn('c1')(function* (roles: RoleContract) {
	const sql = yield* SqlClient
	return yield* findings({
		check: 'C1',
		level: 'error',
		rule: 'An API login acts only by switching to the visitor role (ADR 0002).',
	})(loginViolations(sql, roles, true))
})

/**
 * C1 for the pool's own login: the startup check applies the same rules to
 * `session_user`. A catalog check cannot find a login that is not a member of
 * the visitor role at all, so the API pool checks itself here.
 */
export const sessionLogin = Effect.fn('sessionLogin')(function* (roles: RoleContract) {
	const sql = yield* SqlClient
	return yield* findings({
		check: 'C1',
		level: 'error',
		rule: 'An API login acts only by switching to the visitor role (ADR 0002).',
	})(loginViolations(sql, roles, false))
})

/**
 * Every violation of the API login contract. With `allLogins`, the candidates
 * are every login with an explicit membership path that can act as the
 * visitor role (`SET` or `INHERIT`), because a host may issue many
 * short-lived ones; otherwise the only candidate is `session_user`. An
 * `ADMIN`-only membership cannot act as the visitor, so it is not an API
 * login. Both cases share one query, so a role the catalog checks accepts is
 * a role the API pool accepts.
 */
const loginViolations = (sql: SqlClient, roles: RoleContract, allLogins: boolean) => sql`
  with recursive r as (
    select to_regrole(${roles.visitor}) as visitor, to_regrole(${roles.owner}) as owner
  ),
  members as (
    select a.member as oid from pg_auth_members a, r where a.roleid = r.visitor
    union
    select a.member from pg_auth_members a join members m on a.roleid = m.oid
  ),
  l as (
    select p.oid, p.rolname as name
    from pg_roles p, r
    where (${allLogins} and p.rolcanlogin and r.visitor is not null
           and p.oid in (select oid from members)
           and (pg_has_role(p.oid, r.visitor, 'SET') or pg_has_role(p.oid, r.visitor, 'USAGE')))
       or (not ${allLogins} and p.rolname = session_user)
  )
  select l.name as object, v.problem
  from l join pg_roles p on p.oid = l.oid, r,
    lateral (values
      (not p.rolcanlogin, 'cannot log in'),
      (p.rolsuper, 'is a superuser'),
      (p.rolbypassrls, 'has BYPASSRLS'),
      (r.visitor is not null and not pg_has_role(l.oid, r.visitor, 'SET'),
       'cannot switch to the visitor role ' || ${roles.visitor}),
      (r.visitor is not null and pg_has_role(l.oid, r.visitor, 'USAGE'),
       'inherits the rights of the visitor role ' || ${roles.visitor} || ' without switching'),
      (r.owner is not null and pg_has_role(l.oid, r.owner, 'MEMBER'),
       'can reach the owner role ' || ${roles.owner})
    ) as v(broken, problem)
  where v.broken
  union
  select pg_describe_object(d.classid, d.objid, d.objsubid), 'is owned by ' || l.name
  from l join pg_shdepend d
    on d.refclassid = 'pg_authid'::regclass
   and d.refobjid = l.oid
   and d.deptype = 'o'
   and d.dbid in (0, (select oid from pg_database where datname = current_database()))
  union
  select g.object, 'holds ' || g.privilege || ' through ' || g.grantee::regrole::text
  from l, r, ${appGrants(sql)} as g
  where g.grantee <> 0
    and g.grantee is distinct from r.visitor
    and pg_has_role(l.oid, g.grantee, 'USAGE')
  order by 1, 2`

/**
 * C2: the visitor role cannot log in, has no power beyond its grants, owns
 * nothing and is a member of no other role.
 */
export const c2 = Effect.fn('c2')(function* (roles: RoleContract) {
	const sql = yield* SqlClient
	const { visitor } = roles
	return yield* findings({
		check: 'C2',
		level: 'error',
		rule: 'The visitor role is a NOLOGIN group that owns nothing and reaches no other role (ADR 0002).',
	})(sql`
    with r as (select to_regrole(${visitor}) as visitor)
    select ${visitor} as object, problem from r join pg_roles p on p.oid = r.visitor,
      lateral (values
        (p.rolcanlogin, 'can log in'),
        (p.rolsuper, 'is a superuser'),
        (p.rolbypassrls, 'has BYPASSRLS')
      ) as v(broken, problem)
    where broken
    union all
    select ${visitor}, 'is a member of ' || m.rolname
    from r join pg_roles m on m.oid <> r.visitor and pg_has_role(r.visitor, m.oid, 'MEMBER')
    union all
    ${ownedBy(sql, visitor)}
    order by 1, 2`)
})

/** Objects in this database, and shared objects, that `role` owns. */
const ownedBy = (sql: SqlClient, role: string) => sql`
  select pg_describe_object(d.classid, d.objid, d.objsubid), 'is owned by ' || ${role}
  from pg_shdepend d
  where d.refclassid = 'pg_authid'::regclass
    and d.refobjid = to_regrole(${role})
    and d.deptype = 'o'
    and d.dbid in (0, (select oid from pg_database where datname = current_database()))`

/**
 * Every explicit grant on a schema, table, view, column, sequence or function
 * outside the system schemas and outside extensions: (object, privilege,
 * grantee oid). A grantee of 0 is PUBLIC.
 */
const appGrants = (sql: SqlClient) => sql`(
  select format('schema %s', n.nspname) as object, a.privilege_type as privilege, a.grantee
  from pg_namespace n, aclexplode(n.nspacl) a
  where ${isAppObject(sql, 'pg_namespace', 'n.oid', 'n.nspname')}
  union all
  select format('relation %s', c.oid::regclass), a.privilege_type, a.grantee
  from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
  where ${isAppObject(sql, 'pg_class', 'c.oid', 'n.nspname')}
  union all
  select format('column %s.%I', c.oid::regclass, col.attname), a.privilege_type, a.grantee
  from pg_attribute col
    join pg_class c on c.oid = col.attrelid
    join pg_namespace n on n.oid = c.relnamespace,
    aclexplode(col.attacl) a
  where not col.attisdropped
    and col.attacl is not null
    and ${isAppObject(sql, 'pg_class', 'c.oid', 'n.nspname')}
  union all
  select format('function %s', p.oid::regprocedure), a.privilege_type, a.grantee
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace, aclexplode(p.proacl) a
  where ${isAppObject(sql, 'pg_proc', 'p.oid', 'n.nspname')}
)`
