# Fonts

Literata, licensed under the SIL Open Font License 1.1 (https://openfontlicense.org).
Copyright 2017 The Literata Project Authors (https://github.com/googlefonts/literata).

Static instances cut from Google Fonts' variable Literata (ofl/literata: Literata[opsz,wght].ttf and
Literata-Italic[opsz,wght].ttf) at the weights the design uses, kept to Latin (with Latin Extended and Vietnamese),
Greek and Cyrillic, without hinting:

- Literata-Regular (400, opsz 18), Literata-Text (440, opsz 20), Literata-Semibold (640, opsz 36),
  Literata-Italic (420, opsz 18).

Each instance carries its own family name inside the file ("Literata Text" and so on). Literata declares no Reserved
Font Name. Literata has no African Latin letters (ɛ ɔ ɖ ɓ ɗ ƙ …); lines with them use the phone's own serif
(src/components/bibleFont.ts).
