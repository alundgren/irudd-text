# Working in the authority

## Database

- Only `StateDatabase` opens the database. Each feature has its own store that
  owns its tables, and no other code reads or writes them.
- Never edit a migration that has shipped; append new migrations to `MIGRATIONS`
  so existing user databases upgrade forward cleanly.
- A store that needs periodic upkeep registers it with the shared sweep instead
  of running its own timer. Keep each run short, because it shares a thread with
  edits.
- Use named parameters in SQL, never `?`.

## Effect

- Use Effect for what waits, can fail, or must be cleaned up, such as file
  access and shutdown.
- Keep editing, undo, and selection plain synchronous calls, so nothing can
  happen between reading a buffer's state and replacing it.
- Fail with an `AuthorityError` that has a code, so callers in other processes
  can tell failures apart without reading the message.
