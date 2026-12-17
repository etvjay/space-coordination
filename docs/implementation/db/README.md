# Reference database migration

`001_initial_schema.sql` is a starting PostgreSQL schema aligned with the implementation handoff. It is not automatically production-ready for every repository.

Before applying it:

1. confirm the repository's database provider and migration convention;
2. inspect whether equivalent tables already exist;
3. reconcile names, auth mapping, tenant model and RLS approach;
4. add same-Goal Space/same-tenant integrity checks that fit the existing schema;
5. test migrations on a clean database and the intended development database;
6. test that application routes enforce authorization before using any privileged server database client.

The reference migration enables RLS and adds no client-facing policies. This is intentional for a server-only access pattern. Do not add permissive policies merely to make a browser query work.
