# Sharp AQUOS pour Gladys Assistant

Pilotez vos téléviseurs Sharp AQUOS depuis Gladys, sur votre réseau local,
sans aucun cloud : marche, volume (avec un plafond), sourdine, entrée et
chaîne.

Intégration non officielle, sans lien avec Sharp. Elle n'a jamais été testée
avec un vrai appareil : elle suit la section « Contrôle IP » des modes
d'emploi des téléviseurs Sharp AQUOS. Les retours des propriétaires sont les
bienvenus.

## Avant de commencer

1. Sur le téléviseur, ouvrez les réglages réseau, puis le réglage du contrôle
   IP (« Réglage de commande », « Contrôle IP » ou « AQUOS remote control »
   selon le modèle) et activez le contrôle IP. Le port est 10002, sauf si vous
   l'avez changé.
2. Si vous y avez réglé un identifiant et un mot de passe, saisissez les mêmes
   dans la configuration de l'intégration (un identifiant et un mot de passe
   pour tous vos téléviseurs).
3. Donnez au téléviseur une adresse IP fixe dans votre box : l'adresse est son
   identité dans Gladys.

## Configuration

- **Adresses IP des téléviseurs** : séparées par des virgules, par exemple
  `192.168.1.50, 192.168.1.51`, ou `192.168.1.50:10008` pour un autre port.
- **Identifiant** et **Mot de passe** : seulement s'ils sont réglés sur le
  téléviseur. Le mot de passe est gardé par Gladys dans sa base, jamais
  réaffiché, et envoyé seulement aux téléviseurs aux adresses ci-dessus, quand
  ils le demandent. Un mot de passe sans identifiant est ignoré (dit dans le
  statut).
- **Plafond de volume** (1 à 100, 20 par défaut) : le volume le plus fort que
  Gladys peut régler, sur l'échelle du téléviseur (0 à 60 sur beaucoup de
  modèles).

Chaque téléviseur qui répond apparaît dans l'onglet **Découverte** :
ajoutez-le à Gladys.

### Boutons

- **Vérifier les téléviseurs** : l'état de chaque téléviseur et le plafond de
  volume. Un téléviseur qui a refusé l'identifiant est réessayé une fois.
- **Autoriser l'allumage depuis Gladys** : écrit « allumage par commande
  réseau » (`RSPW2`) sur chaque téléviseur connecté, une fois par appui.
  Appuyez pendant que le téléviseur est allumé : en veille, un téléviseur sans
  ce réglage n'est pas joignable sur le réseau. L'intégration ne l'écrit
  jamais d'elle-même. Il part sur tous les téléviseurs auxquels l'intégration
  est connectée (adresses saisies comprises), pas seulement ceux ajoutés dans
  Gladys. Ce réglage garde le réseau du téléviseur alimenté en veille : la
  consommation en veille est plus forte (parfois contraire à un mode veille
  éco / basse consommation). L'intégration ne le remet jamais à l'arrêt (pas
  de `RSPW0`) : pour le défaire, remettez l'allumage par commande réseau
  (Démarrage rapide / Réglage de commande) sur arrêt dans le menu du
  téléviseur.

## Ce que vous obtenez

| Fonction                       | Type            | Remarques                                                                                    |
| ------------------------------ | --------------- | -------------------------------------------------------------------------------------------- |
| Marche                         | lecture seule   | 1 allumé, 0 en veille ou injoignable                                                         |
| Allumer, Éteindre              | boutons         | Éteindre est protecteur (ci-dessous)                                                         |
| Volume                         | curseur 0 à 100 | plafonné par la configuration                                                                |
| Sourdine                       | lecture seule   |                                                                                              |
| Couper le son, Remettre le son | boutons         | Couper le son est protecteur ; Remettre le son baisse d'abord un volume au-dessus du plafond |
| Entrée                         | liste           | TV (tuner) ou Entrée 1 à 9                                                                   |
| Chaîne                         | nombre 1 à 9999 | chaîne directe (`DCCH`)                                                                      |
| Chaîne suivante, précédente    | boutons         |                                                                                              |

Il n'y a volontairement pas d'interrupteur marche/arrêt : un « tout allumer »
d'un assistant vocal ou d'une scène n'allume jamais un téléviseur.

Le téléviseur est lu toutes les 30 secondes (il n'envoie rien de lui-même).
Une commande est faite quand une lecture faite après elle montre la valeur
demandée ; sinon Gladys affiche « envoyée, sans confirmation » et le
téléviseur est relu 5 et 20 secondes plus tard. L'entrée TV (tuner), la
chaîne et Chaîne suivante / précédente ne peuvent pas être relues : elles
sont faites quand le téléviseur répond OK. Une commande à laquelle le
téléviseur répond `ERR` (en veille, une valeur au-dessus de son maximum, une
entrée ou une chaîne qu'il n'a pas) est signalée comme refusée.

## Le plafond de volume

Chaque volume envoyé passe par le plafond lu juste avant l'envoi : un volume
plus fort est ramené au plafond. Remettre le son lit d'abord le volume et le
baisse au plafond s'il est au-dessus (et ne remet pas le son si le volume ne
peut pas être lu). Après un allumage depuis Gladys, le volume est ramené au
plafond dès que le téléviseur le donne, pendant 2 minutes au plus. Le volume
réglé à la télécommande n'est pas modifié autrement.

## Éteindre et Couper le son

Éteindre et Couper le son passent avant toute autre commande du téléviseur
(les commandes en attente sont annulées), quels que soient le plafond, la
configuration ou une lecture en cours. Si le téléviseur n'est pas connecté,
la commande est gardée 2 minutes (aussi à travers un redémarrage de
l'intégration) et envoyée dès que la connexion revient. Elle est renvoyée,
3 fois au plus, quand le téléviseur n'y a pas répondu, ou quand une lecture
faite juste après (dans les 20 secondes, sur la même connexion) montre
qu'elle n'a pas été appliquée.

Elles ne partent pas, ou cessent d'être envoyées, seulement dans ces cas :

- le téléviseur est encore injoignable 2 minutes après l'appui (et après une
  tentative de connexion faite au-delà) ;
- le téléviseur a refusé l'identifiant ou le mot de passe : les mêmes ne sont
  pas renvoyés d'eux-mêmes ;
- le téléviseur demande un identifiant et aucun n'est saisi dans la
  configuration (la connexion est inutilisable) ;
- le téléviseur a répondu `ERR` (Couper le son ou Éteindre sur un téléviseur
  lu ensuite en veille compte comme fait) ;
- 3 envois ont été faits ;
- le téléviseur a répondu OK, et il n'a été revu allumé (ou avec le son) que
  plus tard (après 20 secondes, ou après une reconnexion) : quelqu'un l'a
  rallumé, et l'intégration ne s'y oppose pas ;
- un Allumer (ou un Remettre le son) envoyé depuis Gladys après elle.

## Identifiant

Quand le téléviseur demande son identifiant, l'identifiant et le mot de passe
sont envoyés une fois par connexion, après leur invite. Si le téléviseur
redemande l'identifiant après le mot de passe, ou ferme la connexion juste
après deux fois de suite, ils sont tenus pour refusés : plus aucun essai
automatique avant que vous les changiez ou appuyiez sur **Vérifier les
téléviseurs**. Après un redémarrage, seule une courte empreinte salée
(8 bits) des identifiants refusés est gardée dans `/data`, jamais le mot de
passe. Un nouveau mot de passe saisi pendant que l'intégration tourne est
toujours essayé. Changé pendant qu'elle était arrêtée, un nouveau mot de
passe a 1 chance sur 256 d'avoir l'empreinte de l'ancien : si le téléviseur
reste en refus après un redémarrage, appuyez sur **Vérifier les
téléviseurs** (un essai ; un succès efface le refus).

Une invite « Login: » qui arrive tard (téléviseur lent) n'est jamais prise
pour un refus : la connexion est rouverte en attendant l'invite plus
longtemps.

## Limites et dépannage

- « Non connecté » : téléviseur débranché, contrôle IP désactivé, ou
  téléviseur en veille sans « allumage par commande réseau » (la plupart des
  modèles coupent alors le réseau).
- « Aucun téléviseur Sharp AQUOS ne répond encore à » : quelque chose a
  répondu à cette adresse, mais pas comme un téléviseur AQUOS, ou rien n'a
  répondu.
- Le téléviseur ferme une connexion inactive depuis 3 minutes ; les lectures
  toutes les 30 s la gardent ouverte.
- L'échelle du volume et les entrées varient selon les modèles : une valeur
  que le téléviseur ne prend pas est refusée par `ERR`, rien n'est changé.
- La chaîne utilise la commande de chaîne directe `DCCH` : certains modèles
  (tuners numériques hors Amérique du Nord) peuvent la refuser ; Chaîne
  suivante / précédente y fonctionnent.

Sharp et son logo sont des marques de Sharp Corporation. Cette intégration est non officielle, sans lien avec Sharp Corporation ni approuvée par Sharp Corporation.
