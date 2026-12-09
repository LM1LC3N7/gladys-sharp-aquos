# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-09

### Changed

- Cover: the official logo of Sharp (with its trademark notice)

## [0.1.1] - 2026-12-02

### Added

- Sharp AQUOS TVs over their local IP control (TCP port 10002): one Gladys
  device per TV, added by IP address.
- Power state, Power on, Power off, volume (capped by `max_volume`), mute
  state, Mute, Unmute, input (TV tuner, inputs 1 to 9), direct channel,
  Channel up and Channel down.
- Protective Power off and Mute: never blocked by the cap, the configuration
  or another command; kept and sent again while not confirmed.
- Login ID and password of the TV, sent only after its prompt; a refused login
  is not sent again by itself; a late prompt is never taken as a refusal.
- "Check the TVs" and "Enable power on from Gladys" (RSPW2) buttons; RSPW2
  keeps the network of the TV powered in standby and is never undone by the
  integration.

[Unreleased]: https://github.com/LM1LC3N7/gladys-sharp-aquos/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-sharp-aquos/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-sharp-aquos/releases/tag/v0.1.1
