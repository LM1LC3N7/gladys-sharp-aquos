# Sharp AQUOS for Gladys Assistant

A [Gladys Assistant](https://gladysassistant.com) external integration for
Sharp AQUOS TVs, over their local IP control (TCP port 10002): power, volume
(capped), mute, input and channel. No cloud, no account.

Unofficial, not affiliated with Sharp. Written after the "IP control" section
of the Sharp AQUOS operation manuals; **never tested with a real device yet**.

- User guide: [English](docs/en.md), [français](docs/fr.md).
- Changes: [CHANGELOG.md](CHANGELOG.md). Decisions and next steps:
  [TODO.md](TODO.md). Rules for contributors: [CLAUDE.md](CLAUDE.md).

## How it works

- One persistent TCP connection per TV (port 10002): the login when the TV
  asks for it, then the power (identity check), then the volume, mute, input
  and model while the TV is on. The TV is read again every 30 seconds (it
  sends nothing by itself, and closes a connection idle for 3 minutes).
- One request on the wire at a time; a request without its answer in time
  closes the connection (an answer carries no name, so a late one must never
  be read as the answer of the next request).
- One Gladys device per TV: Power (read only), Power on, Power off, Volume,
  Muted (read only), Mute, Unmute, Input, Channel, Channel up, Channel down.
  No switch: an "everything on" never powers a TV on.
- The volume cap applies to every volume set from Gladys, to Unmute (the
  volume is lowered first) and after a Power on from Gladys.
- Power off and Mute are protective: never queued behind other commands,
  never blocked by the cap or the configuration, kept and sent again while
  not confirmed.
- The login password is sent only to the TV, after its prompt; a refused
  login is never sent again by itself (a late prompt is never a refusal).
- "Enable power on from Gladys" (`RSPW2`) keeps the network of the TV powered
  in standby (higher standby consumption); the integration never turns it
  back off: undo it in the menu of the TV.

## Development

```bash
npm install
npm test                 # node --test --test-timeout=60000
npm run lint
npm run format:check
npm run mutants          # mutation run (scripts/mutants.json)
npm run cover            # regenerates cover.png
```

The tests run against a fake TV on the loopback interface
(`test/fixtures/fakeSharp.js`, on the TCP server of the test kit copied in
`test/kit/`).

## License

Apache-2.0, see [LICENSE](LICENSE). Third-party notices:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Sharp and its logo are trademarks of Sharp Corporation. This integration is unofficial and is not affiliated with, endorsed or sponsored by Sharp Corporation.
