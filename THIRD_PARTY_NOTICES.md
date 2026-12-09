# Third-party notices

The protocol of this integration (`src/sharp/`) follows the "IP control" /
"Controlling the TV with a PC" section of the Sharp AQUOS operation manuals
(published by Sharp, for example the LC-70LE632U manual): the eight-character
commands ended by a carriage return, the "OK" / "ERR" answers, the "?"
queries, the login ID and password of the IP control setup, the 3-minute idle
close, and the commands POWR, RSPW, VOLM, MUTE, IAVD, ITVD, DCCH, CHUP, CHDW
and MNRD.

No third-party code was read, copied or installed for it. The only runtime
dependency is the Gladys integration SDK (`@gladysassistant/integration-sdk`,
Apache-2.0).

The test kit copied in `test/kit/` comes from `gladys-testkit` (Apache-2.0,
same author).

Sharp and its logo are trademarks of Sharp Corporation. This integration is unofficial and is not affiliated with, endorsed or sponsored by Sharp Corporation.
