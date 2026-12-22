# Working in the authority

## Database

- Only `StateDatabase` opens the database. Each feature has its own store that
  owns its tables, and no other code reads or writes them.
- A store that needs periodic upkeep registers it with the shared sweep instead
  of running its own timer. Keep each run short, because it shares a thread with
  edits.
- Use named parameters in SQL, never `?`.
