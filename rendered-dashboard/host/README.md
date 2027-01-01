# Host services

Installed to `/usr/local/sbin` on the machine that runs the AFK clients.

- `mch-afk-reconnect.py`: reconnects dropped clients.
- `mch_sessions.py`: keeps every saved Microsoft sign-in usable. It refreshes a stopped account every 6 hours, and refreshes at once when a reconnect does not get back in. It writes `shared/accounts.json`, which the dashboard shows.
- `boxhealth.py`: answers `ok` or `degraded`, adding `signin=alert` when an account needs attention.

Tests: `python3 -m unittest test_sessions`.

A new Microsoft sign-in is only needed when Microsoft refuses the saved refresh token.
