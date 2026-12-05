---
status: proposed
---

# The host issues the roles; the project checks their privilege, not their name

An app connects to Postgres through two connection strings and one role name.
The project does not create roles or databases. A separate provisioner on the
database host creates the roles and logins the app needs. Any Postgres host
that can run a provisioner can serve the app, so moving to another vendor
means running the provisioner there and changing the connection strings.

The project does not dictate what the host calls its roles. A host may issue
one long-lived API login or many short-lived ones, and each provisioner names
them its own way. The contract below states each role by the privilege it
holds, and the project finds it that way.

## The role contract

| Role            | Guarantee                                                                                                                                                                                                | How the project finds it                                                                                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner           | Owns the database and every object in it. Row-level security does not limit it.                                                                                                                          | `pg_database.datdba` of the connected database. No name is derived from it.                                                                                                     |
| Visitor         | A `NOLOGIN` group that holds the grants app SQL uses. Row-level security applies to it.                                                                                                                  | `DATABASE_VISITOR`, required. The project never derives a name.                                                                                                                 |
| Migration login | A login whose sessions act as the owner role. Runs migrations, the worker, and session checks.                                                                                                           | The user of `DATABASE_URL`. Delivery checks that the session acts as the owner, not that the login has a name.                                                                  |
| API login       | A login that is a member of the visitor role with `SET`, without `INHERIT`. It owns nothing, is no member of the owner role, and has no `BYPASSRLS`. It has no rights until a transaction sets the role. | The user of `AUTH_DATABASE_URL` is the one the visitor pool uses. C1 checks every login with an explicit membership path that can act as the visitor role (`SET` or `INHERIT`). |

A host may issue many API logins: a dynamic-credential provider such as
OpenBao creates a login per lease, and each one must meet the API login rules
for as long as it exists. The project therefore checks every login that can
act as the visitor role, not one name. On a host that issues short-lived
logins, the set changes between checks; that is the host's rotation, not a
contract violation.

A login whose membership carries only `ADMIN` (neither `SET` nor `INHERIT`)
cannot act as the visitor, so it is not an API login and C1 does not report
it. PostgreSQL gives the creator of a role exactly such a membership when a
non-superuser with `CREATEROLE` creates it, as the plain-SQL provisioner
does.

The `<db>_test` and `<db>_shadow` copies of a database are owned by the same
owner role and use the same roles. The checker reads the owner from the
connected database, so it works the same on a copy.

The app receives:

- `DATABASE_URL`: the migration login (the owner pool);
- `AUTH_DATABASE_URL`: an API login (the visitor pool);
- `DATABASE_VISITOR`: the visitor role name.

The project checks the contract at startup and in its tests. `Visitor.layer`
checks the API pool's `session_user` against the API login rules and check C2;
the checker's C1 checks every login that can act as the visitor role. A
host that breaks the contract fails startup with a message that lists each
finding, instead of serving requests without row-level security.

## Consequences

- A name in a migration comes from the role contract, not from a convention.
  Migrations may use `:DATABASE_OWNER` and `:DATABASE_VISITOR`; the API login's
  name is not available to them, because the project does not know it. SQL
  that needs an API login reads it from a function or a catalog query.
- A host whose roles use other names, or whose API logins are short-lived,
  needs no project change: it sets `DATABASE_VISITOR` and the two URLs.
- A check never asks "is the API login named X?". It asks what the login can
  do, so a rename or a new login cannot bypass the check.

## Provisioners

- **server-ansible**: its Alchemy resource `Postgres.Database` creates the
  owner and visitor group roles, and OpenBao issues the logins. It runs in
  production and in `ops dev db`.
- **Plain SQL**: one idempotent script that a role with `CREATEROLE` runs. It
  serves local development without server-ansible, CI, and hosts where the
  operator has SQL access only.
- **Alchemy**: Alchemy v2 is built on Effect v4. A provisioner could be an
  Alchemy resource that the app's own stack declares. Extracting it from
  server-ansible needs the role setup separated from the OpenBao login
  issuance.

## To verify before acceptance

These are assumptions about managed hosts, not tested:

- Neon, RDS and Supabase let a non-superuser role create roles and grant
  membership as above.
- Each host offers the extensions the auth SQL needs. The feature
  `passwords` needs `pgsodium`, which is not a trusted extension, so the host
  creates it as a superuser; most managed hosts do not offer it. pgsodium
  grants usage on its schema to `PUBLIC`, so the host also revokes that and
  grants usage to the owner role only; otherwise the visitor can call it
  (check C3). Apps add
  others (`citext`, `pg_hashids`, `vector`) that some hosts do not offer.
- The host keeps bound parameters out of the server log at every
  `log_statement` level: `log_parameter_max_length` and
  `log_parameter_max_length_on_error` are 0, set where an app login cannot
  change them (server-ansible sets them on the server's command line).
  Password sign-in sends the password as a bound parameter.
- Extensions: server-ansible creates them as a superuser, so that untrusted
  extensions work (`PostgresProvisioning.ts:248`). Managed hosts give no
  superuser, so the provisioner can create only the extensions the host
  allows.
- `graphile-migrate commit` needs a third URL with rights to create the
  shadow database (`ROOT_DATABASE_URL`, written by `ops dev db`). This is a
  development-only need, and the role contract does not cover it yet.
- Rotated passwords: OpenBao issues logins with a time to live. Nomad restarts
  the task when a value changes, so the app reads the URL once at startup.
  Another host's rotation may need the pool to reconnect with a new password.
