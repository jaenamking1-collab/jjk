---
paths:
  - "tools/privacy_guard.py"
  - ".claude/hooks/public-guard.py"
---
# Native Git privacy guards

- This repository is public. Never put conversation archives, personal documents,
  database snapshots, private keys or credentials in it.
- Native pre-commit checks staged additions; native pre-push must check every
  outgoing commit, including intermediate commits that later remove a secret.
- A missing remote baseline or failed inspection must block the upload.
- Do not bypass a privacy rejection. Remove the sensitive change from all
  outgoing commits or retain it privately, then run the guard again.
- Use disposable repositories and dummy content to test actual push rejection.
- Reports must list paths and categories only, never matching secret values.
- Private deny terms belong outside the repository, in the user's local vault.
- Native hooks are machine-local. A tracked script alone does not prove the
  second computer has installed or executed it.
- Session startup must update the private protection code before running its
  installer or archive sync; if that update fails, do not run archive sync.
