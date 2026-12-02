# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration** for Sharp AQUOS TVs, over their
local IP control (TCP port 10002): a Node.js service (Node 22+, ESM, no build
step) that runs in its own sandboxed Docker container and talks to Gladys
through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js)
(v0.16). Its only runtime dependency is the SDK (the TCP client is
`node:net`). It started from the official JavaScript template; the protocol
follows the "IP control" section of the Sharp AQUOS operation manuals
(`THIRD_PARTY_NOTICES.md`). Decisions are recorded in `TODO.md`.

## Commands

```bash
npm install
npm test                                  # node --test --test-timeout=60000
node --test test/app.test.js              # one file
node --test --test-name-pattern "volume"  # tests whose name matches
npm run cover                             # regenerates cover.png
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                          SDK wiring only (src/handlers.js registers before connect())
src/handlers.js                   every SDK handler -> SharpAquosApp (shared with the tests)
src/app.js                        devices, commands, volume cap, protective commands, login refusals, status
src/sharp/link.js                 one TV: TCP, login, identity, state, poll, spaced reconnection
src/sharp/connection.js           one session: login, one request at a time, a stalled one closes it
src/sharp/protocol.js             lines, prompts, requests, strict parsing (pure, untrusted input)
src/model.js                      TVs -> Gladys devices and states (pure)
src/store.js                      /data/sharp-aquos.json
src/constants.js                  frozen keys, limits, timings
src/config.js                     DEFAULT_CONFIG (mirrors the manifest defaults) + normalization
gladys-assistant-integration.json manifest: name, config_schema, actions, image...
docs/en.md, docs/fr.md            user documentation, re-hosted by Gladys (mandatory)
test/                             node --test, fake Gladys + fake TV (test/fixtures/, test/kit/)
scripts/mutants.mjs               mutation run (scripts/mutants.json), run before a release
.github/scripts/release.mjs       release helpers (manifest bump, changelog), tested in test/
```

## Rules

- **External ids are forever.** Build them with
  `gladys.externalIds(type, platformId)`. Here `platformId` is
  `<host>_<port>` (the protocol gives no serial number). Gladys keys devices,
  their history, scenes and dashboards on them: changing the format creates
  new devices and orphans the old ones. The same goes for every key users
  store: manifest `config_schema`, `actions`, feature keys, option values.
- **The volume cap is a safety rule.** Every volume sent goes through the cap
  read just before sending; never add a path (scene action, widget, volume
  up) that bypasses it. Unmute lowers a volume above the cap first.
- **Power off and Mute are protective**: never queued behind another command,
  never blocked by the cap, the configuration, a read or a full queue. Never
  add a condition in front of them; `docs/*.md` list exactly when they do not
  leave.
- **No switch** for power or mute: an "everything on" must not power a TV on.
  Buttons and read-only states only. Never a toggle command (`MUTE0`, `ITGD`).
- **The password** goes to the socket of the TV only, after its prompt: never
  in a log, an error, a status or /data (an 8-bit salted fingerprint of a
  refused login only). A refused login is never sent again by itself.
- **No TV setting written by itself**: `RSPW2` only from its button.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand (0.1.0 was set once by hand, see `TODO.md`).
  `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language.
  `test/manifest.test.js` ties the manifest to the code: change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync. Files are
  UTF-8 without BOM (`test/encoding.test.js`).
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never leave the loopback interface.
- **Features follow the core model.** Every feature has a numeric `min` and
  `max` (0/0 for text and select), `read_only` and `has_feedback`: Gladys
  answers HTTP 422 otherwise, and the SDK's fake Gladys does not check it
  (`test/helpers/coreFeature.js` does). Devices carry `should_poll: false`.
