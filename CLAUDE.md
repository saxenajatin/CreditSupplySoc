# Cooperative Credit & Supply Society Management System

- Plan: `docs/IMPLEMENTATION_PLAN.md`. Work phase by phase, and finish each phase's exit criteria before starting the next.
- Binding rules: `docs/DEVELOPMENT_RULES.md`. Read them before changing schema, money logic, accounting, auth or UI text.
- Database objects use the lowercase `cssl_` prefix (tables, `cssl_sp_*`, `cssl_fn_*`, `cssl_vw_*`, `cssl_trg_*`, constraints, indexes).
- The database is Supabase project `shyamsparsh`. No Supabase Storage. Only the API accesses the DB.
- Never use JS `number` for money. Use `decimal.js` through `@cssl/financial-engine`, with `NUMERIC` in the DB.
- All user-facing text goes through i18n keys (en + gu). `i18n:check` must pass.
- Windows dev machine (path contains `&`): npm scripts run via Git Bash (`.npmrc`); never use tools that spawn through cmd.exe.
- Commands: `npm run ci` (all gates), `npm run db:start|db:migrate|db:seed`, `npm run dev:api`, `npm run dev:admin`.
- New migration: `npm run migrate:new -w @cssl/database -- <name> --sql 004_x.sql` (Prisma DDL + SQL files + lockdown).
