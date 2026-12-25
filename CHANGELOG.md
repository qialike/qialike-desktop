# Changelog

> Directories the model must not read or write: Settings -> Security -> select a directory

Versioning is [SemVer](https://semver.org/).

**One line per change point.** Every entry is a single line: the change point in bold first, then one
clause saying what it means for the user. Do not wrap it, do not add a second sentence, do not add a
commit hash — engineering detail, evidence and open questions belong in the maintainers' own
development record, which is not published with this repository.

## [0.11.1] - 2026-12-25

### Changed

- **Windows Computer Use ships the signed helper** — Smart App Control no longer blocks the helper that a local build left unsigned.
- **Updates from the GitCode mirror download only the changed blocks** — the updater uses sequential single-range requests instead of downloading the whole installer.

### Fixed

- **Updates fall back to the GitCode mirror when neither source answers** — a network that cannot reach GitHub still checks and downloads updates.
- **A failed update check routes again on the next try** — leaving an unreachable network or waiting for a mirror to recover no longer needs an application restart.
- **A timed-out update feed is reported as a network failure** — `ERR_CONNECTION_TIMED_OUT` no longer shows as an unknown error.

## [0.11.0] - 2026-12-25

### Changed

- **Harness `0.3.0-rc.5`, CLI `0.18.0`** — `bash` / `pwsh` calls that omit `description` now run instead of failing validation; the provider catalogue, limits and gateway tables are unchanged.

### Fixed

- **A shell command that outlives its timeout no longer shows as completed** — the tool card stays generic when the command continues as a background job.

## [0.10.0] - 2026-12-16

### Changed

- **Harness `0.3.0-rc.3`, CLI `0.17.0`** — the session format is now v4; the provider catalogue, limits and gateway tables are unchanged.

### Added

- **Settings → General → Data management can import DeepSeek chats** — the desktop offers file import from the website's export ZIP, with no account sign-in.

### Fixed

- **Session export keeps the error flag of a failed tool call** — the new session format puts `isError` on the message itself, so an export no longer reads it as success.
- **The selected colour scheme in the theme picker follows the theme** — its fill and border use theme tokens instead of fixed neutral greys.

## [0.9.4] - 2026-12-05

### Changed

- **CLI `0.16.5`** — it reworks only the CLI's own `qialike upgrade`; the model layer and catalogue mounted here are untouched, so nothing behaves differently.

## [0.9.3] - 2026-12-05

### Changed

- **CLI `0.16.4`** — brings `/security` and the refreshed catalogue; the guards are mounted here.

### Added

- **Settings → Security puts directories off limits** — no file tool reaches them, in any mode.
- **The kernel mask follows that list** — a confined shell cannot reach them on Linux or macOS.
- **A shell command naming one is refused** — every mode and platform, from the command text.
- **The browser reaches every Windows drive** — a drive root's parent row lists the other volumes.
- **Four mainland platforms join the catalogue** — Qianfan, Hunyuan, Spark, Baichuan, new models.

### Fixed

- **Kimi For Coding points at the Kimi Code console** — inherited with the CLI's catalogue.
- **The two DeepSeek alias rows say `alias`** — display names only; the ids are unchanged.

## [0.9.2] - 2026-11-30

### Changed

- **CLI `0.16.3`** — brings the self-kill patch; the provider layer is unchanged.
- **The catalogue is scoped to your region** — a wrong guess is corrected by hand, as the README describes.

### Fixed

- **A command that would kill the app is refused** — `-match 'qialike'` matches its own Host.
- **A withheld provider stays hidden even if the user switched it off** — region wins.
- **Removing a provider deletes its key** — re-adding asks for a new one.
- **A provider whose key was set without a profile can be deleted** — the row offers Delete key.
- **A removal says whether the key went with it** — the notice states the result.
- **Editing a provider no longer empties its model list** — the form starts from the current models.
- **The interface stays Chinese and English** — the Language menu no longer offers languages this product has no text for.

## [0.9.1] - 2026-11-26

### Changed

- **CLI `0.16.1`** — the provider list is scoped to the machine's region.

## [0.9.0] - 2026-11-23

### Changed

- **Harness `0.2.2-rc.5`, CLI `0.16.0`** — the auth method reverses, one base default moves.

### Fixed

- **Host boots on rc.5** — `connection.authenticatedUrl()` is back.
- **Web search pinned to the per-search API** — not the model route.
