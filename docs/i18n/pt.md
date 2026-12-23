# Portuguese (pt) interface standard

**No native speaker has signed this off.** It rests on published style guides, shipped translation files and vendor help pages read on 2026-12-22.
Terms are in `scripts/i18n-glossary/pt.json`. This page covers style.

## Variety and register

- Brazilian Portuguese. Say arquivo, salvar, excluir, tela, usuário, equipe, baixar.
- Address the user as **você**. Never tu, never "o usuário" for the reader.
- Leave the pronoun and "seu/sua" out when the meaning is clear: "Salve as alterações".
- Drop "por favor". Drop "com sucesso" when the past tense already says it.
- Do not mark the user's gender. Reword instead of writing "(a)". Role names use the generic masculine.
- The product is masculine: **o Aquilla**, no Aquilla, do Aquilla. Most messages do this. A few say "a Aquilla".

## Buttons, menus, sentences

| Place | Form | Example |
|---|---|---|
| Button, menu item | Infinitive | Salvar alterações |
| Help, empty state, placeholder | você imperative | Escolha um arquivo |
| What a control does | Present, 3rd person | Abre um arquivo |
| In progress | Gerund and … | Salvando… |
| Done | Participle that agrees | Projeto arquivado |
| Failure now | Não foi possível + infinitive | Não foi possível salvar |
| Short failure | Falha ao + infinitive | Falha ao salvar |
| Confirm | Tem certeza de que deseja…? | Tem certeza de que deseja excluir esta célula? |
| Section title | Noun | Importação |

- Sentence case everywhere: "Configurações do projeto", "Líder de projeto".
- Languages, months and weekdays are lower case inside a sentence.
- Remover: the thing still exists elsewhere. Excluir: it is destroyed.

## Punctuation, quotes, digits

- Quotes are “ ”, with ‘ ’ inside. This is the CLDR form. The catalog mixes curly and straight quotes; use curly.
- Use the single character … with no space before it.
- Full sentences end with a period. Labels and buttons do not.
- No comma before "e" in a simple list. Lower case after a colon.
- English long dashes often read as copied. Use a comma, a colon or a new sentence.
- Decimal comma, thousands point: 1.500 and 1,5. Percent has no space: 50%. Time is 18:30.
- Pass numbers and dates through the formatter. Do not type separators in a string.

## Plurals

- `pt` has **one**, **many** and **other**. In Brazil **zero takes `one`**: "0 arquivo".
- So a `one` form must keep {count}. "Um arquivo" would show for zero. A separate "Nenhum arquivo" message is better.
- `many` is for exact millions: "1.000.000 de arquivos". Never let "de" into `other`.
- Verbs and participles must agree: "1 célula foi validada", "2 células foram validadas".

## Kept as in English

- Aquilla, Autopilot, partner names and AI model names.
- USFM, IDML, CSV, SRT, VTT, TBX, API, URL, PDF. The Portuguese noun goes first: "arquivo USFM".
- Link, site, login, token, chat, offline, layout, upload (noun), briefing. Keys: Esc, Enter, Shift.
- Translate AI as **IA**. Write **e-mail** with a hyphen.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | "Draft" as composing | Redigir livros | Gerar rascunhos dos livros |
| 2 | Two concepts, one name | Instruções de tradução (for the brief) | Briefing de tradução |
| 3 | Noun for a verb on a button | Baixa | Baixar |
| 4 | Two words for one action | Buscar / Pesquisar | Pesquisar |
| 5 | Wrong object | Ocultar linha (for "Hide cell") | Ocultar célula |
| 6 | Retired mixed up with out of date | Transcrição obsoleta | Transcrição desatualizada |
| 7 | English word left in | Quais takes | Quais tomadas |
| 8 | Title case | Líder de Projeto | Líder de projeto |
| 9 | Automatic check as human review | Revisar (for "Check") | Verificar |
| 10 | "Supported" word for word | Formato não suportado | Formato não compatível |

Also look for "verso" (say versículo), "renderização" for a term's rendering (say equivalente), and European words: ficheiro, guardar, eliminar, ecrã, utilizador, dobragem. None of these was found in the catalog on 2026-12-22.

## Pairs that must stay apart

- **Validar** is a person confirming a cell or take. **Aprovar** is for terms, suggestions and proposed changes. **Verificação** is automatic. **Revisar** is a person reading. **Verificação comunitária** is the one check made by people.
- **Faixa de idioma** is a language lane. **Trilha** is an audio track. Do not shorten the lane to "faixa".
- **Obsoleto** is a retired concept. **Desatualizado** is content behind its source.
- **Briefing de tradução** is the brief. **Instruções** is what the AI is told. Both sit in the same settings list.
- **Prazo** is a deadline. **Data prevista** is a plan item's target date.
- **Gravar** is for sound. **Salvar** is for data. **Gravação** is the thing; **Gravando** is the state.
- **Dispensar** closes a notice. **Descartar** throws work away.
- **Origem** is the source text. **Fonte** is a typeface or a data source.

## Church-tradition sensitivities

- God's name divides traditions. Brazilian Bibles print SENHOR, Senhor, Javé, Iahweh or Jeová.
- Do not put a divine name in sample text. Settings about divine names are the exception. There, show more than one choice.
- Never let a check or prompt "correct" a team's choice, including the capitals in SENHOR.
- Use "texto bíblico" in labels and "as Escrituras" in prose. "Palavra de Deus" is a statement of faith.
- Say "deuterocanônicos", never "apócrifos", and "Antigo Testamento", not "Velho". Do not assume 66 books.
- A style check must not flag tu or vós in a translation. The Nova Almeida Atualizada keeps them in prayers.
- Say "língua indígena" or "língua minoritária", not "dialeto". Say "língua de sinais", not "linguagem".
- Never suggest that AI approves Scripture. AI drafts; a person validates.

## Open questions for a native speaker

1. Is "faixa de idioma" clear at first sight? Microsoft uses "raia" for a board lane. No tool was found with a language lane.
2. Is "briefing de tradução" right for church teams? It is attested in Brazil. "Encargo de tradução" is the academic word.
3. Is "equivalente" clear for a key term's rendering? No other tool was found that uses it.
4. Is "entrada" clear for a subtitle cue? No source was found.
5. Is "base terminológica" clear, or would "termos-chave" do for the whole list?
6. Is "validar" heard as a person's judgement? In other tools it often means an automatic check.

## Sources opened

Read while deciding this standard:
- https://learn.microsoft.com/pt-br/azure/devops/boards/boards/expedite-work?view=azure-devops (partly machine-like)
- https://repositorio.ufu.br/bitstream/123456789/39795/1/Tradu%c3%a7%c3%a3oComentadaFuncionalista.pdf and https://revistadaanpoll.emnuvens.com.br/revista/article/download/1141/936/0 (brief)
- https://gitlab.com/gitlab-org/gitlab/-/raw/master/locale/pt_BR/gitlab.po (low weight) and https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/pt_BR/LC_MESSAGES/django.po
- https://raw.githubusercontent.com/audacity/audacity/audacity3/locale/pt_BR.po and https://invent.kde.org/multimedia/kdenlive/-/raw/master/po/pt_BR/kdenlive.po
- https://support.apple.com/pt-br/guide/garageband/gbnd12d6cde1/mac and https://support.google.com/drive/answer/2494822?hl=pt-BR
- https://raw.githubusercontent.com/sillsdev/web-xforge/master/src/SIL.XForge.Scripture/ClientApp/src/assets/i18n/non_checking_pt_BR.json
- https://raw.githubusercontent.com/sillsdev/transcriber/HEAD/localization/TranscriberAdmin-pt.xlf (uneven, mixes European forms) and https://www.fvpo.com.br/tob
- https://docs.github.com/pt/copilot/concepts/agents/copilot-cli/autopilot and https://docs.weblate.org/pt-br/latest/user/checks.html

Read by the two researchers (main ones; full lists in their notes): Microsoft, Mozilla, GNOME, LibreOffice and WordPress pt-BR style guides, CLDR, ALEM, the Brazilian Bible Society, and
- https://download.microsoft.com/download/8/e/3/8e349e32-9eb9-4b63-9909-7586b94a24dd/por-bra-StyleGuide.pdf and https://br.wordpress.org/team/handbook/traducao/boas-praticas/
- https://github.com/unicode-org/cldr-json and https://www.wycliffe.org.br/sobre
- https://anais.unievangelica.edu.br/index.php/extensao/article/download/8353/4026/17371 (validação comunitária)
