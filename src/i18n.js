// -----------------------------------------------------------------------------
// The texts users read in Gladys (configuration buttons, connection status),
// in English and French. Never a password, never an invalid entry typed.
// -----------------------------------------------------------------------------

const both = (en, fr) => ({ en, fr });
const list = (items) => items.join(', ');
const join = (lines) => ({
  en: lines.map((l) => l.en).join(' · '),
  fr: lines.map((l) => l.fr).join(' · '),
});

export const T = {
  noDevice: both(
    'No TV known yet: type their IP addresses in the configuration.',
    'Aucun téléviseur connu : saisissez leurs adresses IP dans la configuration.',
  ),
  check: (lines, maxVolume) =>
    join([...lines, both(`Volume cap: ${maxVolume}`, `Plafond de volume : ${maxVolume}`)]),
  checkLine: (label, state, error) => {
    if (error === 'login_refused') {
      return both(
        `${label}: login ID or password refused by the TV (tried again now once)`,
        `${label} : identifiant ou mot de passe refusé par le téléviseur (réessayé une fois maintenant)`,
      );
    }
    if (error === 'login_needed') {
      return both(
        `${label}: the TV asks for a login ID, type it in the configuration`,
        `${label} : le téléviseur demande un identifiant, saisissez-le dans la configuration`,
      );
    }
    if (state === null || state === undefined) {
      return both(
        `${label}: not connected (TV unplugged, IP control off, or standby without network)`,
        `${label} : non connecté (téléviseur débranché, contrôle IP désactivé, ou veille sans réseau)`,
      );
    }
    const en = [state.power === true ? 'on' : state.power === false ? 'standby' : 'power unknown'];
    const fr = [
      state.power === true ? 'allumé' : state.power === false ? 'en veille' : 'marche inconnue',
    ];
    if (Number.isInteger(state.volume)) {
      en.push(`volume ${state.volume}`);
      fr.push(`volume ${state.volume}`);
    }
    if (typeof state.mute === 'boolean') {
      en.push(state.mute ? 'muted' : 'not muted');
      fr.push(state.mute ? 'en sourdine' : 'sans sourdine');
    }
    return both(`${label}: connected, ${en.join(', ')}`, `${label} : connecté, ${fr.join(', ')}`);
  },
  powerOnResult: (lines) => join(lines),
  powerOnLine: (label, outcome) => {
    const texts = {
      done: both(
        `${label}: power on by network command enabled`,
        `${label} : allumage par commande réseau activé`,
      ),
      refused: both(
        `${label}: refused by the TV (ERR); enable it in the network settings of the TV`,
        `${label} : refusé par le téléviseur (ERR) ; activez-le dans les réglages réseau du téléviseur`,
      ),
      unsure: both(
        `${label}: sent, without answer from the TV`,
        `${label} : envoyé, sans réponse du téléviseur`,
      ),
      unreachable: both(
        `${label}: not connected, nothing sent (the TV must be on)`,
        `${label} : non connecté, rien envoyé (le téléviseur doit être allumé)`,
      ),
    };
    return texts[outcome] ?? texts.unsure;
  },
  unreachable: (names) =>
    both(
      `Not connected (TV unplugged, IP control off, or standby without network), tried again at spaced intervals: ${list(names)}.`,
      `Non connectés (téléviseur débranché, contrôle IP désactivé, ou veille sans réseau), réessayés à intervalles espacés : ${list(names)}.`,
    ),
  noAnswerAt: (addresses) =>
    both(
      `No Sharp AQUOS TV answers yet at: ${list(addresses)}.`,
      `Aucun téléviseur Sharp AQUOS ne répond encore à : ${list(addresses)}.`,
    ),
  loginRefused: (names) =>
    both(
      `Login ID or password refused by: ${list(names)}. Not tried again until the credentials change or "Check the TVs" is pressed (if you just changed the password and the TV stays refused after a restart, press "Check the TVs").`,
      `Identifiant ou mot de passe refusé par : ${list(names)}. Plus essayé avant un changement d'identifiants ou un appui sur « Vérifier les téléviseurs » (si vous venez de changer le mot de passe et que le téléviseur reste en refus après un redémarrage, appuyez sur « Vérifier les téléviseurs »).`,
    ),
  loginNeeded: (names) =>
    both(
      `These TVs ask for a login ID: ${list(names)}. Type the ID and password set on the TV in the configuration.`,
      `Ces téléviseurs demandent un identifiant : ${list(names)}. Saisissez l'identifiant et le mot de passe réglés sur le téléviseur dans la configuration.`,
    ),
  loginInvalid: (reason) =>
    reason === 'password_without_username'
      ? both(
          'A password without a login ID is ignored: type the login ID too.',
          'Un mot de passe sans identifiant est ignoré : saisissez aussi l’identifiant.',
        )
      : both(
          `The ${reason === 'password' ? 'password' : 'login ID'} is ignored: 32 printable ASCII characters at most.`,
          `${reason === 'password' ? 'Le mot de passe' : 'L’identifiant'} est ignoré : 32 caractères ASCII imprimables au plus.`,
        ),
  invalidEntries: (count) =>
    both(
      `${count} invalid ${count === 1 ? 'address' : 'addresses'} ignored in the configuration (an IPv4 address, with an optional port).`,
      `${count} ${count === 1 ? 'adresse invalide ignorée' : 'adresses invalides ignorées'} dans la configuration (une adresse IPv4, avec un port facultatif).`,
    ),
  configUnread: both(
    'The configuration could not be read from Gladys: asked again at spaced intervals; meanwhile the TVs already created stay controlled, with the last volume cap known.',
    "La configuration n'a pas pu être lue depuis Gladys : redemandée à intervalles espacés ; en attendant, les téléviseurs déjà créés restent pilotés, avec le dernier plafond de volume connu.",
  ),
  dataReset: both(
    'The saved TV list was unreadable and was reset (kept aside as sharp-aquos.json.bad); the TVs are found again from their addresses.',
    'La liste enregistrée des téléviseurs était illisible et a été réinitialisée (gardée à part dans sharp-aquos.json.bad) ; les téléviseurs sont retrouvés par leurs adresses.',
  ),
  dataUnreadable: both(
    'The saved data (/data) cannot be read: read again every few seconds, nothing written over it meanwhile.',
    'Les données enregistrées (/data) ne peuvent pas être lues : relues toutes les quelques secondes, rien n’est écrit par-dessus en attendant.',
  ),
};
