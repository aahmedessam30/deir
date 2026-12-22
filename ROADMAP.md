# Roadmap

What each release holds is recorded in [CHANGELOG.md](CHANGELOG.md).

| Version | What it is | State |
| --- | --- | --- |
| **v0.1.0** | The NestJS server on SQLite, accounts with invites and roles, local and server mode with laptops linked to a server, the npm package and a Docker image, and the Office floor. | Released on 2026-12-22. |
| **v0.1.1** | Install a project's skills from the dashboard, on a branch with a pull request or in place, from the computer or a paired phone. | Released on 2026-12-23. |
| **v1.0.0** | **Stable** after real use on real projects, in both modes. | Planned. |
| **Later** | A **signed single-file executable per OS** (Windows, macOS, Linux), so people who are not developers can install Deir without Node.js or npm. | Planned. |

**Hosting server mode** needs a host that runs a long-lived Node.js process: a VPS or a Docker host. Shared
PHP hosting cannot run it. Local mode needs only the user's own computer.

The dates follow the work, not a calendar: a release is cut when its checks below pass.

## How a release is cut

1. **Green CI on `develop`**: every job (Ubuntu, Windows and macOS on Node 22 and 24).
2. **A real test on a project**: install from a clean clone as the README says, run the office, and take one
   feature through the flow with live agents.
3. **A release branch** off `develop`: `git switch -c release/x.y.z develop`. Only release work goes there: the
   version in every `package.json`, the `CHANGELOG.md` section (move `Unreleased` under `x.y.z - date`), and
   fixes found in the last checks. Build and test before each commit.
4. **Merge** `release/x.y.z` into `main` and back into `develop`, both with `--no-ff`.
5. **Tag** the merge commit on `main`: `git tag -a vX.Y.Z -m "vX.Y.Z"`, then push `main`, `develop` and the tag.
6. **A GitHub Release** for the tag, with the notes from that version's `CHANGELOG.md` section.

Between releases every change is a `feature/`, `fix/`, `refactor/` or `docs/` branch off `develop`, merged back
with `--no-ff` after `npm run build` and `npm test` pass, and listed under `Unreleased` in the changelog.
