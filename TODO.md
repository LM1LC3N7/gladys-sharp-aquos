# TODO — Sharp AQUOS v1

Handoff document: what is done, what was decided, what comes next. Keep it
up to date at the end of every milestone.

## Working method

- One milestone at a time, one commit per milestone, tests green before moving on.
- After each milestone: `npm run format:check`, `npm run lint`, `npm test`
  (Node 22 and 24), `npm audit --omit=dev`, `npm run mutants` (one at a
  time, under `memcap`), `npx github:GladysAssistant/integration-store .`,
  then update README, `docs/en.md`, `docs/fr.md`, `CHANGELOG.md` and this file.
- The `gladys-assistant-integration` topic is added at the first real release
  only.

## Status

- [x] **Milestone 1 — local control** (2026-12-02): TVs added by IP address;
      one persistent TCP connection per TV with the login when asked, the
      power (identity check), the volume, mute, input and model while on, a
      read every 30 s and a spaced reconnection; one Gladys device per TV with
      power state, Power on, Power off, volume capped by `max_volume`, mute
      state, Mute, Unmute, input, channel, Channel up and down; protective
      Power off and Mute (never blocked, kept, sent again while not
      confirmed); login refusal kept (8-bit salted fingerprint); "Check" and
      "Enable power on" buttons; docs en/fr. Tested against a fake TV on the
      loopback interface only, never with a real TV.
- [ ] **Milestone 2 — real TVs** (testers with an AQUOS). To check first:
  - the exact login exchange: the prompts ("Login:" / "Password:", with or
    without line ends), what the TV sends after a right password, and what
    it does after a wrong one (asks again, or closes);
  - the query form: `POWR????` (used here) or `POWR?   `; the answer of
    `IAVD????` on the tuner (ERR, 0?) and the input numbers per series;
  - `CHUP0` / `CHDW0` / `ITVD0` (parameter 0 or blank) and the direct
    channel command of European digital tuners (`DCCH` refused? `DTVD`?);
  - the volume scale (0..60 or 0..100) and whether `VOLM` answers in
    standby;
  - whether the connection survives a power off with RSPW2 (then the power
    off is confirmed by a read), and how long a power on takes;
  - the number of IP clients the TV accepts (the Sharp app and Gladys
    together);
  - the exact values of RSPW (0/1/2): the meaning of `2` comes from the
    manual read, not from a test; and how long the TV takes to send
    "Login:" (a late prompt makes the link wait `loginWaitLate`).
- [ ] **Milestone 3 — more**: per-TV credentials; the input names; picture
      and sound modes; discovery (none in the protocol: typed addresses).
- [ ] **Milestone 4 — first release**: Docker image build check, Release
      workflow, topic, then the store validator once the image is published.

## Decisions

- **Version 0.1.0** set by hand once (package.json, lock, manifest,
  `docker_image`); the Release workflow owns it from now on.
- **Protocol**: the "IP control" section of the Sharp AQUOS operation
  manuals (LC-70LE632U read online, December 2026). No library read or
  ported; no third-party code.
- **Identity**: the address (`<host>_<port>`): the protocol gives no serial
  number. A TV created in Gladys is known again from its external id when
  /data is lost.
- **One request at a time, a stalled one closes the connection**: answers
  carry no name ("OK", "ERR", a value), so a late answer would be read as
  the answer of the next request. The link reconnects (a protective command
  asks it at once, 2 s apart at most).
- **No switch**: power and mute are buttons plus read-only states, so an
  "everything on" never powers a TV on; Power off and Mute are the
  protective commands (never blocked), Power on, Unmute and the volume go
  through the cap.
- **Protective resend**: a power off / mute is sent again (3 sends) when the
  TV never answered it (timeout, connection lost, restart: in doubt it goes),
  or when a read on the same connection within 20 s of an "OK" shows it not
  applied. Whether the TV answered OK is kept in /data: an acknowledged one
  is never sent again after a restart (a read confirms it, or shows the TV
  turned on again: not fought). An "OK" followed by the TV seen on later, or after a
  reconnection, means someone turned it on again: not fought (the TV sends
  no reports, so nothing else can tell a remote press from a failure).
  Mute or Power off answered ERR, then the power read 0: done (nothing
  plays, the TV is already in standby).
- **Commands without read back**: the tuner input (`ITVD`), the direct
  channel and Channel up / down are done on the OK of the TV (nothing to
  read them back with); every other command is confirmed by a read.
- **Inputs**: a fixed list, TV + Input 1..9 (IAVD); the TV refuses those it
  lacks (ERR). No input names in the protocol.
- **Channel**: `DCCH` (direct channel of the manuals), 1..9999 bounded by
  the four parameter characters; the TV refuses what it cannot tune.
- **Login**: one ID and password for all TVs; sent once per connection,
  after the prompt; a refusal ("Login:" again after the password, or the
  connection closed right after it twice in a row) stops the automatic
  attempts. Lifted by new credentials (a full hash in memory decides while
  running; after a restart, an 8-bit salted fingerprint in /data, so a new
  password may collide 1 time in 256: then "Check" tries it; assumed, the
  fingerprint stays at 8 bits; credentials changed while the module runs are
  always tried, whatever their fingerprint), or by "Check the TVs" (one
  attempt). A login asked with no ID configured is a status note, not a
  refusal. A refusal needs credentials written on that connection: a
  "Login:" prompt coming after `loginWait` is a slow TV (the link reconnects
  and waits `loginWaitLate`), never a refusal.
- **RSPW2 written only from its button**: the module never changes a TV
  setting by itself, and never writes RSPW0 (it keeps the network powered in
  standby, a higher standby consumption: undone in the menu of the TV).
- **Volume cap default 20**: the scale is 0..60 on many models.
- **Countries**: none (Sharp AQUOS is sold worldwide).
- **Keywords** (for the store, when it takes them): sharp, aquos, tv,
  television, ip control.
- **Forum**: no dedicated topic, no post from this module's work; the recap
  is posted by the lot.
- Logo (2026-12-09): official, header of global.sharp (assets/common/images/logo-sharp.svg); Site Policy (global.sharp/policy-e.html, Copyright/Trademark Policy) is a general clause on the site content, no logo or brand rule; owner Sharp Corporation read there and in the footer.

## Next patch

- Review r2 minors (`_lots/lot26/reviews/sharp-aquos-r2.md`): LOGIN_LATE reconnects at once (`schedule(0)`, no `failures += 1`), so a held Off after a restart does not wait the 10 s backoff; reset `slowLogin` when a connection gets no prompt; tests for Unmute after Mute, `capVolume` after an Off, protective `read()`.
