# French (fr) interface standard

**No native speaker has signed this off.** It rests on published style guides, shipped translation files and vendor help pages read on 2026-12-22.
Terms are in `scripts/i18n-glossary/fr.json`. This page covers style.

## Variety and register

- Standard French, France spelling and spacing. It must read well in Africa and Canada too.
- Address the user as **vous**. Never tu. Every app read does this. Do not use "on" for the user.
- Formal but plain. Short sentences, active voice, present tense.
- Prefer neutral wording: "Voulez-vous vraiment supprimer… ?", not "Êtes-vous sûr…". Otherwise use the generic masculine. No median dot: it is hard for second-language readers.
- Drop English cheerfulness, most exclamation marks and "avec succès".
- "e-mail", not "courriel" or "mail". "IA", not "AI".

## Buttons, menus, sentences

| Place | Form | Example |
|---|---|---|
| Button, menu item | Infinitive | Enregistrer les modifications |
| Help, empty state | vous imperative | Choisissez un fichier |
| Title, tab, log event | Noun | Historique des versions |
| In progress | Noun and … | Synchronisation… |
| Done | Participle that agrees | Fichier importé. |
| Failure | Impossible de + infinitive | Impossible d'enregistrer |
| Nothing there | Aucun + singular | Aucun commentaire |

- Sentence case everywhere: "Responsable de projet". Languages, months and days are lower case in a sentence.
- Keep accents on capitals: Équipe, État, Échec, À réviser.
- Do not mix infinitive and imperative inside one sentence.

## Punctuation, quotes, digits

- Put a no-break space (U+00A0) before `:` `;` `!` `?` `%` and inside « ». The file now has about 1,500 ordinary spaces there. The mark can wrap alone to the next line. This is the largest mechanical fix. A script can do it.
- Use U+00A0 everywhere. Do not mix in the narrow U+202F by hand. Canada puts no space before ; ! ? but one file cannot serve both.
- Quotes are « ». Use “ ” only inside them.
- Apostrophes: about 3,800 straight and 760 curly ship today. Keep the straight one, because it is the majority and both are readable. Guides prefer the curly one. If the team switches, convert the whole file at once.
- Use the single character … with no space before it.
- Full sentences end with a full stop. Labels and buttons do not.
- Long dashes often read as copied from English. Use a colon, comma or new sentence.
- Pass numbers and dates through the formatter. French shows 12 345,6 and 22/12/2026. Sizes are Ko, Mo, Go.

## Plurals

- `fr` has **one**, **many** and **other**. Zero takes **one**: "0 fichier". Never test for `count === 1`.
- `many` is for exact millions. With digits, use the same text as `other`. Only compact or spelled forms need "de": "1 million de cellules" (unverified).
- Participles and adjectives agree too: "2 cellules validées".
- Avoid "ligne(s)". Use plural forms, or "Non lus : 3".
- A status word agrees with its noun: cellule validée, fichier validé, prise validée.

## Kept as in English

- Aquilla, partner names and AI model names.
- USFM, IDML, CSV, SRT, VTT, TBX, API, URL, PDF. The French noun goes first: "fichier USFM". No plural s: "des PDF".
- Web, cloud, Markdown. A token is "jeton". Keys: Échap, Entrée, Maj, Suppr, Espace.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | "Valider" for commit | L'agent peut désormais valider | L'agent peut désormais appliquer les modifications |
| 2 | Upload called import or download | Importer l'audio (Upload) | Téléverser l'audio |
| 3 | Same role, two names | Relecteur / Réviseur | Réviseur |
| 4 | Two concepts, one word | Chef de Projet (Project lead) | Responsable de projet |
| 5 | Rendering taken as graphics | Ajouter un rendu | Ajouter un équivalent |
| 6 | Dismiss read as reject | Rejeter (close a hint) | Ignorer |
| 7 | Agreement with a hidden noun | Informatif (tag on a voice) | Informative |
| 8 | Article left out | Choisir chapitre | Choisir un chapitre |
| 9 | "Avec succès" on every result | 3 éléments importés avec succès | 3 éléments importés |
| 10 | Bare "piste" for a lane | Gérer les pistes… | Gérer les pistes de langue… |

Also look for "déroger" as a button (say ignorer), "vers" for a verse (say verset), "jouer" for audio (say lire), and "supporter" (say prendre en charge).

## Pairs that must stay apart

- **Valider** is a person confirming a cell or take. **Approuver** is for terms and proposed changes. **Appliquer** writes them. **Vérification** is automatic.
- **Réviser** is work on a translation. **Examiner** is looking at a request, a change or a plan before deciding.
- **Importer** brings content into cells. **Téléverser** sends a file. **Télécharger** gets one.
- **Enregistrer** means both save and record. A record button must name its object: "Enregistrer une prise".
- **Annuler** means both cancel and undo. Where both show, name the object: "Annuler l'importation".
- **Restaurer** is restore. **Rétablir** is redo. **Réinitialiser** is reset.
- **Supprimer** destroys. **Retirer** takes off a list.
- **Réplique** is a cue. **Repère** is a marker, such as a footnote sign.
- **Responsable de projet** is the role. **Chef de projet** is the named project manager.
- **Forfait** is a subscription. **Plan** is the work plan.

## Church-tradition sensitivities

- God's name divides French Bibles. Segond and most Protestant Bibles print l'Éternel. TOB prints le SEIGNEUR. Catholic liturgy says le Seigneur. Others print Yahvé or Jéhovah.
- Do not put a divine name in sample text. Settings about divine names are the exception. There, show more than one choice. Never let a check "correct" a team's choice.
- Say "les Écritures" with a capital and an accent. Lower-case "écriture" means writing. "Texte biblique" is safest in labels.
- Say "livres deutérocanoniques", never "apocryphes". Do not assume 66 books.
- Book names differ: Ésaïe or Isaïe, Siracide or Ben Sira. Psalm numbers differ too, so do not use one as a sample.
- Do not list only Segond as an example Bible. Never suggest that AI approves Scripture.

## Open questions for a native speaker

1. Is "piste de langue" clear? "Piste" is also an audio track, and a film's language track. "Couloir" is attested only for board rows.
2. "Brouillon" or "ébauche"? Paratext and Scripture Forge users know "ébauche". "Brouillon" is the everyday word, and it ships.
3. Is "rétrotraduction" clear to Paratext users, who read "retraduction"?
4. Is "réplique" clear for a cue that holds no dialogue?
5. Is "brief de traduction" understood in West and Central Africa? "Cahier des charges" and "consignes de traduction" are the alternatives.
6. Should the feature stay "Autopilote", or be "Pilote automatique"?

## Sources opened

Read while deciding this standard:
- https://gitlab.com/gitlab-org/gitlab/-/raw/master/locale/fr/gitlab.po and https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/fr/LC_MESSAGES/django.po
- https://raw.githubusercontent.com/sillsdev/web-xforge/HEAD/src/SIL.XForge.Scripture/ClientApp/src/assets/i18n/non_checking_fr.json and https://manual.paratext.org/fr/10.BT
- https://raw.githubusercontent.com/SubtitleEdit/subtitleedit/main/src/ui/Assets/Languages/French.json and https://raw.githubusercontent.com/AndBible/and-bible/develop/app/src/main/res/values-fr/strings.xml
- https://learn.microsoft.com/fr-fr/azure/devops/boards/boards/expedite-work and https://learn.microsoft.com/fr-fr/azure/devops/repos/tfvc/find-view-changesets (may be machine-translated)
- https://docs.cloud.google.com/speech-to-text/docs/multiple-voices?hl=fr and https://vitrinelinguistique.oqlf.gouv.qc.ca/fiche-gdt/fiche/26531665/mainteneur
- https://docs.github.com/fr/copilot/how-tos/copilot-cli/use-copilot-cli/use-autopilot-mode (may be machine-translated)

Read by the two researchers (main ones; full lists in their notes):
- https://download.microsoft.com/download/c/7/9/c7921dbd-4531-4a4e-8490-e4656d739f3d/fra-fra-StyleGuide.pdf
- https://fr.wordpress.org/team/handbook/polyglots/recommandations/ and https://translate.wordpress.org/locale/fr/default/glossary/
- https://vitrinelinguistique.oqlf.gouv.qc.ca/fiche-gdt/fiche/2075523/televerser and https://github.com/unicode-org/cldr-json
- https://translation.bible/publications/sycomore/13.2/Le_Sycomore_13.2_2019.pdf and https://www.ataa.fr/documents/ET-HS2-complet.pdf
