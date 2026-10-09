# FIT Tracker — Obsidian UI spec

Source: `design/fit-tracker-obsidian.fig` (OpenPencil, `fig-kiwi` v101, created 2026-10-04). ![thumbnail](thumbnail.png)

**Extraction method:** full binary decode, not string scraping. `canvas.fig` chunk 0 (raw deflate) is the kiwi schema, chunk 1 (zstd) the message; decoded with `kiwi-schema` (`decodeBinarySchema` → `compileSchema` → `decodeMessage`), yielding 627 node changes (244 FRAME, 236 TEXT, 63 VECTOR, 25 RECTANGLE, 20 INSTANCE, 19 ELLIPSE, 7 SYMBOL, 9 VARIABLE, 1 VARIABLE_SET). All sizes, paddings, colours and strings below come from decoded node fields. Fills in the file are literal RGB values (no variable aliases are bound); token names were assigned by exact hex match against the `FIT Tracker / Light` collection. Colours with no matching variable are listed as raw hex.

Conventions used in the hierarchy listings:

- `WxH` = node size in px (canvas is 1440x900 per screen).
- `[row|col gap G pad T R B L justify J align A]` = auto-layout (Figma stack): direction, item spacing, padding top/right/bottom/left, primary-axis and cross-axis alignment.
- `fill-width` = `flex: 1` along the parent's main axis; `stretch` = `align-self: stretch`.
- `fill Token #HEX`, `border Npx Token #HEX` (all borders are `INSIDE`, i.e. `box-sizing: border-box`), `radius N`.
- Text: `Family Style Size[/LineHeight] "string"`; alignment shown only when not left.
- `icon name WxH stroke …` = Lucide-style stroke icon (vectors collapsed). Names map 1:1 to Obsidian's built-in Lucide set (`setIcon(el, 'network')` etc.).
- `at (x,y)` = absolute position inside a non-auto-layout parent.

## (a) Design tokens

### Colour variables — collection `FIT Tracker / Light` (single mode `Mode 1`)

| Token | Hex | Used for |
|---|---|---|
| Surface | #FFFFFF | Pane/card background, text on Primary |
| Chrome | #F3F5F7 | Window bar, status bar, sidebar, tab strip |
| Line | #DFE5EB | Borders, dividers, switch-off track, slider track |
| Ink | #202C3B | Primary text |
| Muted | #64748B | Secondary text, inactive icons |
| Primary | #263B53 | Buttons, links, checked boxes, progress fill, graph nodes |
| Selected | #E8EEF4 | Selected row bg, progress track, pills, section-hub nodes |
| Done | #287865 | Completed state, switch-on, success text, check icons |
| Attention | #A96B20 | Unrated, warnings, changes detected, failures |

### Non-token colours (raw hex in the file)

| Hex | Used for | Suggested token name |
|---|---|---|
| #9CACBD | Unchecked checkbox border, to-study status ring, section-hub node border | `--fit-line-strong` |
| #A5B5C6 | Secondary (outline) button border, selected attachment button border, selected graph-node ring | `--fit-line-emphasis` |
| #CCD7E0 | Graph edges (1.5 px) | `--fit-graph-edge` |
| #F5F5F5 | Canvas page background (not part of UI) | — |

### Typography

Families: **Inter** (UI) and **Inter Tight** (display headings). Weights: Regular 400, Medium 500, Semi Bold 600.

| Role | Family / weight | Size / line height | Count |
|---|---|---|---|
| Page title (section note) | Inter Tight 600 | 34 / 40 | 1 |
| Page title (start, state board) | Inter Tight 600 | 30 / 36 | 3 |
| Graph title | Inter Tight 600 | 28 / 34 | 1 |
| Card hero / subject code | Inter Tight 600 | 24 / 29 | 3 |
| Inspector item title, state card title | Inter Tight 600 | 23 / 28 | 4 |
| Card heading | Inter 600 | 18 / 22 | 7 |
| Activity heading, graph hub label | Inter 600 | 17 / 21 (16 / 19 variant) | 4 + 1 |
| Body large | Inter 400 | 15 / 23-24 | 2 |
| Body | Inter 400 | 14 / 17 (23 for paragraphs) | 19 |
| Emphasis body | Inter 600 / 500 | 14 | 7 / 2 |
| UI default | Inter 400 | 13 / 16 (21 for paragraphs) | 60 |
| Button / tab / strong label | Inter 500 | 13 / 16 | 16 |
| Bold label | Inter 600 | 13 / 16 | 5 |
| Small / meta | Inter 400 | 12 / 15 (19-20 for paragraphs) | 88 |
| Small emphasis | Inter 500 / 600 | 12 | 2 / 1 |
| Micro (status bar, table header) | Inter 400 | 11 / 13 | 8 |

No letter-spacing is set anywhere. Line heights without an explicit value are the font's natural height (≈1.2-1.23x).

### Radii

| Value | Used for |
|---|---|
| 2 | Slider track and fill, legend section swatch |
| 3 | Checkbox (16-17 px), progress bar (5 px tall) |
| 4 | Pill / tag |
| 5 | Table row highlight, attachment button (80x30) |
| 6 | Buttons (38 / 36 / 32 px tall), inputs, dropdowns |
| 8 | Cards / panels |
| 9 | Graph section-hub node (42x42) |
| 10 | Switch track (34x20, i.e. pill) |

### Spacing

Spacing values in use (gaps and paddings): 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 32, 40, 48. Core scale: **4 · 6 · 8 · 10 · 12 · 16 · 20 · 24 · 32**.

- Card padding 24 (compact cards 20/24 or 16/24, inspector sections 20).
- Card-to-card gap 24; inside card 16-18; label/value stacks 4-6.
- Main pane content padding: 28 32 24 32 (start), 20 32 20 32 (start after login), 28 40 24 40 (section note).
- Row heights: tree row 32, table row 52-60, activity row 26-31, button 38, tab strip 46, window bar 40, status bar 28.

### Fixed dimensions

| Element | Size |
|---|---|
| Window | 1440x900 |
| Window bar | 1440x40 |
| Status bar | 1440x28 |
| Ribbon (icon rail) | 48 wide |
| File explorer sidebar | 236 wide (284 incl. ribbon) |
| Main pane with inspector | 808 wide |
| Item inspector (right side panel) | 348 wide |
| Tab | 126-174 x 46 |
| Switch | 34x20, knob 14 |
| Checkbox | 16 (tables) / 17 (lists) |
| Progress bar | 5 tall |
| Slider | track 4 tall, handle 18 |

## (b) Screen: 00 · Start — Moodle login & local folder

First-run start page before Moodle login. Main pane = tabbed `FIT Tracker` view with heading, two side-by-side import source cards (Moodle login 631.2 wide, Local folder 436.8 wide; both `fill-width`, i.e. flex 1.445:1 from their content), and an "Import activity / Local folder" progress card.

- frame **00 · Start — Moodle login & local folder** 1440x900 [col gap 0 pad 0 justify start align start] fill Surface #FFFFFF
  - instance **Chrome / Window bar** 1440x40 → instance of `Chrome / Window bar`
  - frame **Workspace** 1440x832 [row gap 0 pad 0 justify start align start] stretch
    - instance **Chrome / Vault navigation** 284x832 → instance of `Chrome / Vault navigation`
    - frame **Start pane** 1156x832 [col gap 0 pad 0 justify start align start] fill-width stretch
      - frame **Tabs** 1156x46 [row gap 0 pad 0 justify start align center] stretch fill Chrome #F3F5F7
        - frame **Frame** 174x46 [row gap 0 pad 0 22 0 22 justify space-between align center] stretch fill Surface #FFFFFF
          - text **Text** 71x16 fill Ink #202C3B Inter Medium 13 "FIT Tracker"
          - icon `x` 12x12 stroke Muted #64748B
        - icon `plus` 16x16 stroke Muted #64748B
      - frame **Start content** 1156x786 [col gap 24 pad 28 32 24 32 justify start align start] fill-width stretch
        - frame **Start heading** 1092x61 [row gap 0 pad 0 justify space-between align center] stretch
          - frame **Frame** 397x61 [col gap 8 pad 0 justify start align start]
            - text **Text** 243x36 fill Ink #202C3B Inter Tight Semi Bold 30/36 "Study workspace"
            - text **Text** 397x17 fill Muted #64748B Inter Regular 14 "Connect Moodle or add the material already on your device."
          - frame **Frame** 173x38 [row gap 12 pad 0 12 0 12 justify start align center] radius 6 border 1px Line #DFE5EB
            - text **Text** 123x16 fill Ink #202C3B Inter Regular 13 "2026–2027 / Winter"
            - icon `chevron-down` 14x14 stroke Muted #64748B
        - frame **Import sources** 1092x280 [row gap 24 pad 0 justify start align start] stretch
          - frame **Moodle login panel** 631.2x280 [col gap 18 pad 24 24 24 24 justify start align start] fill-width radius 8 border 1px Line #DFE5EB
            - frame **Frame** 583.2x22 [row gap 0 pad 0 justify space-between align start] stretch
              - text **Text** 66x22 fill Ink #202C3B Inter Semi Bold 18 "Moodle"
              - text **Text** 84x15 fill Muted #64748B Inter Regular 12 "Not connected"
            - frame **Frame** 583.2x101 [col gap 10 pad 8 0 8 0 justify start align start] stretch
              - text **Text** 583.2x29 stretch fill Ink #202C3B Inter Tight Semi Bold 24/29 "Your enrolled courses, in one place"
              - text **Text** 583.2x46 stretch fill Muted #64748B Inter Regular 14/23 "Sign in through VUT in an Obsidian web tab. Then choose courses to import their pages and files."
            - frame **Frame** 583.2x17 [row gap 9 pad 0 justify start align center] stretch
              - frame **Frame** 17x17 [row gap 0 pad 0 justify center align center] radius 3 fill Primary #263B53
                - icon `check` 13x13 stroke Surface #FFFFFF
              - text **Text** 137x16 fill Ink #202C3B Inter Regular 13 "Remember this device"
            - frame **Frame** 583.2x38 [row gap 16 pad 0 justify start align center] stretch
              - instance **Control / Primary button** 136x38 → instance of `Control / Primary button` label "Log in to Moodle"
              - text **Text** 179x15 fill Muted #64748B Inter Regular 12 "Reuse until the session expires."
          - frame **Local folder panel** 436.8x280 [col gap 18 pad 24 24 24 24 justify start align start] fill-width radius 8 border 1px Line #DFE5EB
            - frame **Frame** 388.8x22 [row gap 10 pad 0 justify start align center] stretch
              - icon `folder` 20x20 stroke Primary #263B53
              - text **Text** 103x22 fill Ink #202C3B Inter Semi Bold 18 "Local folder"
            - text **Text** 388.8x46 stretch fill Muted #64748B Inter Regular 14/23 "Add an existing subject folder with your notes, files and progress."
            - frame **Frame** 388.8x38 [row gap 8 pad 0 justify center align center] stretch radius 6 border 1px #A5B5C6
              - icon `folder` 15x15 stroke Primary #263B53
              - text **Text** 121x16 fill Primary #263B53 Inter Medium 13 "Choose local folder"
            - text **Text** 388.8x19 stretch fill Muted #64748B Inter Regular 12/19 "Use its current structure. No Moodle login needed."
            - rectangle **Rectangle** 388.8x1 stretch fill Line #DFE5EB
            - frame **Frame** 388.8x16 [row gap 0 pad 0 justify space-between align start] stretch
              - text **Text** 98x16 fill Ink #202C3B Inter Medium 13 "3 local subjects"
              - text **Text** 102x16 fill Primary #263B53 Inter Regular 13 "Browse subjects"
        - frame **Import activity / Local folder** 1092x277 [col gap 16 pad 22 24 22 24 justify start align start] stretch radius 8 border 1px Line #DFE5EB
          - frame **Frame** 1044x23 [row gap 0 pad 0 justify space-between align center] stretch
            - frame **Frame** 216x23 [row gap 12 pad 0 justify start align center]
              - text **Text** 120x21 fill Ink #202C3B Inter Semi Bold 17 "Import activity"
              - frame **Frame** 84x23 [row gap 0 pad 4 8 4 8 justify start align start] radius 4 fill Selected #E8EEF4
                - text **Text** 68x15 fill Primary #263B53 Inter Regular 12 "Local folder"
            - text **Text** 86x16 fill Primary #263B53 Inter Regular 13 "Cancel import"
          - frame **Frame** 1044x16 [row gap 0 pad 0 justify space-between align center] stretch
            - frame **Frame** 234x16 [row gap 12 pad 0 justify start align start]
              - text **Text** 89x16 fill Ink #202C3B Inter Semi Bold 13 "IAL–Algoritmy"
              - text **Text** 133x16 fill Muted #64748B Inter Regular 13 "Indexing existing files"
            - text **Text** 82x16 fill Muted #64748B Inter Regular 13 "42 of 64 files"
          - frame **Frame** 1044x5 stretch radius 3 fill Selected #E8EEF4
            - rectangle **Rectangle** 670x5 at (0,0) radius 3 fill Primary #263B53
          - frame **Frame** 1044x93 [col gap 0 pad 0 justify start align start] stretch
            - frame **Frame** 1044x31 [row gap 10 pad 0 justify start align center] stretch
              - icon `check` 18x18 stroke Done #287865
              - text **Text** 856x16 fill-width fill Ink #202C3B Inter Regular 13 "IAL.toml"
              - text **Text** 150x15 fill Muted #64748B Inter Regular 12 right "Progress loaded"
            - frame **Frame** 1044x31 [row gap 10 pad 0 justify start align center] stretch
              - icon `check` 18x18 stroke Done #287865
              - text **Text** 856x16 fill-width fill Ink #202C3B Inter Regular 13 "Přednášky/Přednášky.md"
              - text **Text** 150x15 fill Muted #64748B Inter Regular 12 right "Section indexed"
            - frame **Frame** 1044x31 [row gap 10 pad 0 justify start align center] stretch
              - icon `refresh-cw` 18x18 stroke Primary #263B53
              - text **Text** 856x16 fill-width fill Ink #202C3B Inter Regular 13 "Prezentace/02_2026_ADT_seznamy.pdf"
              - text **Text** 150x15 fill Muted #64748B Inter Regular 12 right "Indexing"
          - rectangle **Rectangle** 1044x1 stretch fill Line #DFE5EB
          - frame **Frame** 1044x15 [row gap 0 pad 0 justify space-between align start] stretch
            - text **Text** 333x15 fill Muted #64748B Inter Regular 12 "4 sections found · Existing ratings and completion retained"
            - text **Text** 69x15 fill Primary #263B53 Inter Regular 12 "View details"
  - instance **Chrome / Status bar** 1440x28 → instance of `Chrome / Status bar`

## (b) Screen: 03 · Start after login — Courses & updates

Start page after login. Moodle card becomes a course table with an optional remote-change-check switch (on), select-all checkbox, three course rows (selected/changed, no changes, not imported) and an import footer. Activity card shows a Moodle download in progress.

Note: the footer primary button instance carries a component-prop assignment `Refresh IAL` but the rendered symbol override (and the 73 px width) is **`Import`**. Implement `Import` (or `Import selected`); treat `Refresh IAL` as a stale prop value.

- frame **03 · Start after login — Courses & updates** 1440x900 [col gap 0 pad 0 justify start align start] fill Surface #FFFFFF
  - instance **Chrome / Window bar** 1440x40 → instance of `Chrome / Window bar`
  - frame **Workspace** 1440x832 [row gap 0 pad 0 justify start align start] stretch
    - instance **Chrome / Vault navigation** 284x832 → instance of `Chrome / Vault navigation`
    - frame **Start pane** 1156x832 [col gap 0 pad 0 justify start align start] fill-width stretch
      - frame **Tabs** 1156x46 [row gap 0 pad 0 justify start align center] stretch fill Chrome #F3F5F7
        - frame **Frame** 174x46 [row gap 0 pad 0 22 0 22 justify space-between align center] stretch fill Surface #FFFFFF
          - text **Text** 71x16 fill Ink #202C3B Inter Medium 13 "FIT Tracker"
          - icon `x` 12x12 stroke Muted #64748B
        - icon `plus` 16x16 stroke Muted #64748B
      - frame **Start content** 1156x786 [col gap 16 pad 20 32 20 32 justify start align start] fill-width stretch
        - frame **Start heading** 1092x61 [row gap 0 pad 0 justify space-between align center] stretch
          - frame **Frame** 355x61 [col gap 8 pad 0 justify start align start]
            - text **Text** 243x36 fill Ink #202C3B Inter Tight Semi Bold 30/36 "Study workspace"
            - text **Text** 355x17 fill Muted #64748B Inter Regular 14 "Choose courses, import updates or add a local folder."
          - frame **Frame** 173x38 [row gap 12 pad 0 12 0 12 justify start align center] radius 6 border 1px Line #DFE5EB
            - text **Text** 123x16 fill Ink #202C3B Inter Regular 13 "2026–2027 / Winter"
            - icon `chevron-down` 14x14 stroke Muted #64748B
        - frame **Import sources** 1092x402 [row gap 24 pad 0 justify start align start] stretch
          - frame **Moodle course menu / Checks on** 631.2x402 [col gap 10 pad 20 24 20 24 justify start align start] fill-width stretch radius 8 border 1px Line #DFE5EB
            - frame **Frame** 583.2x22 [row gap 0 pad 0 justify space-between align center] stretch
              - text **Text** 140x22 fill Ink #202C3B Inter Semi Bold 18 "Moodle courses"
              - frame **Frame** 230x15 [row gap 6 pad 0 justify start align center]
                - ellipse **Ellipse** 6x6 fill Done #287865
                - text **Text** 148x15 fill Done #287865 Inter Regular 12 "Connected · Remembered"
                - text **Text** 64x15 fill Muted #64748B Inter Regular 12 "Disconnect"
            - frame **Optional unfetched-change check** 583.2x51 [row gap 0 pad 8 0 8 0 justify space-between align center] stretch
              - frame **Frame** 549.2x35 [col gap 4 pad 0 justify start align start] fill-width
                - text **Text** 184x16 fill Ink #202C3B Inter Medium 13 "Check for unfetched changes"
                - text **Text** 306x15 fill Muted #64748B Inter Regular 12 "Optional · Checked just now · Does not download files"
              - instance **Control / Switch on** 34x20 → instance of `Control / Switch on`
            - frame **Course table labels** 583.2x22 [row gap 10 pad 0 8 0 8 justify start align center] stretch
              - frame **Frame** 16x16 [row gap 0 pad 0 justify center align center]
                - frame **Select all changed courses / Checked** 16x16 [row gap 0 pad 0 justify center align center] radius 3 fill Primary #263B53
                  - icon `check` 12x12 stroke Surface #FFFFFF
              - text **Text** 319.2x15 fill Primary #263B53 Inter Medium 12 "Select all with changes"
              - text **Text** 94x13 fill Muted #64748B Inter Regular 11 "Local update"
              - text **Text** 104x13 fill Muted #64748B Inter Regular 11 "Unfetched changes"
            - frame **IAL selected / New material detected** 583.2x54 [row gap 10 pad 0 8 0 8 justify start align center] stretch radius 5 fill Selected #E8EEF4
              - frame **Frame** 20x20 [row gap 0 pad 0 justify center align center]
                - frame **IAL / Selected for import** 16x16 [row gap 0 pad 0 justify center align center] radius 3 fill Primary #263B53
                  - icon `check` 12x12 stroke Surface #FFFFFF
              - frame **Frame** 319.2x33 [col gap 4 pad 0 justify start align start] fill-width
                - text **Text** 93x16 fill Primary #263B53 Inter Semi Bold 13 "IAL · Algoritmy"
                - text **Text** 58x13 fill Muted #64748B Inter Regular 11 "IAL 26/27Z"
              - text **Text** 94x15 fill Muted #64748B Inter Regular 12 "Today, 10:42"
              - text **Text** 104x15 fill Attention #A96B20 Inter Medium 12 "2 new materials"
            - frame **IFJ / No detected changes** 583.2x52 [row gap 10 pad 0 8 0 8 justify start align center] stretch
              - frame **Frame** 20x20 [row gap 0 pad 0 justify center align center]
                - rectangle **IFJ / Not selected** 16x16 radius 3 border 1px #9CACBD
              - frame **Frame** 319.2x33 [col gap 4 pad 0 justify start align start] fill-width
                - text **Text** 125x16 fill Ink #202C3B Inter Regular 13 "IFJ · Formální jazyky"
                - text **Text** 56x13 fill Muted #64748B Inter Regular 11 "IFJ 26/27Z"
              - text **Text** 94x15 fill Muted #64748B Inter Regular 12 "Yesterday"
              - text **Text** 104x15 fill Done #287865 Inter Regular 12 "None detected"
            - frame **INP / Not imported** 583.2x52 [row gap 10 pad 0 8 0 8 justify start align center] stretch
              - frame **Frame** 20x20 [row gap 0 pad 0 justify center align center]
                - rectangle **INP / Not selected** 16x16 radius 3 border 1px #9CACBD
              - frame **Frame** 319.2x33 [col gap 4 pad 0 justify start align start] fill-width
                - text **Text** 127x16 fill Ink #202C3B Inter Regular 13 "INP · Návrh počítačů"
                - text **Text** 59x13 fill Muted #64748B Inter Regular 11 "INP 26/27Z"
              - text **Text** 94x15 fill Muted #64748B Inter Regular 12 "Never imported"
              - text **Text** 104x15 fill Muted #64748B Inter Regular 12 "Not local yet"
            - rectangle **Rectangle** 583.2x1 stretch fill Line #DFE5EB
            - frame **Frame** 583.2x38 [row gap 0 pad 0 justify space-between align center] stretch
              - frame **Frame** 510.2x33 [col gap 5 pad 0 justify start align start] fill-width
                - text **Text** 204x13 fill Muted #64748B Inter Regular 11 "1 course selected · 2026–2027 / Winter"
                - text **Text** 96x15 fill Primary #263B53 Inter Regular 12 "Import options ⌄"
              - instance **Control / Primary button** 73x38 → instance of `Control / Primary button` label "Import"
          - frame **Local folder panel** 436.8x280 [col gap 18 pad 24 24 24 24 justify start align start] fill-width radius 8 border 1px Line #DFE5EB
            - frame **Frame** 388.8x22 [row gap 10 pad 0 justify start align center] stretch
              - icon `folder` 20x20 stroke Primary #263B53
              - text **Text** 103x22 fill Ink #202C3B Inter Semi Bold 18 "Local folder"
            - text **Text** 388.8x46 stretch fill Muted #64748B Inter Regular 14/23 "Add an existing subject folder with your notes, files and progress."
            - frame **Frame** 388.8x38 [row gap 8 pad 0 justify center align center] stretch radius 6 border 1px #A5B5C6
              - icon `folder` 15x15 stroke Primary #263B53
              - text **Text** 121x16 fill Primary #263B53 Inter Medium 13 "Choose local folder"
            - text **Text** 388.8x19 stretch fill Muted #64748B Inter Regular 12/19 "Use its current structure. No Moodle login needed."
            - rectangle **Rectangle** 388.8x1 stretch fill Line #DFE5EB
            - frame **Frame** 388.8x16 [row gap 0 pad 0 justify space-between align start] stretch
              - text **Text** 98x16 fill Ink #202C3B Inter Medium 13 "3 local subjects"
              - text **Text** 102x16 fill Primary #263B53 Inter Regular 13 "Browse subjects"
        - frame **Import activity / Moodle** 1092x251 [col gap 10 pad 16 24 16 24 justify start align start] fill-width stretch radius 8 border 1px Line #DFE5EB
          - frame **Frame** 1044x19 [row gap 0 pad 0 justify space-between align center] stretch
            - frame **Frame** 197x19 [row gap 12 pad 0 justify start align center]
              - text **Text** 113x19 fill Ink #202C3B Inter Semi Bold 16 "Import activity"
              - text **Text** 72x15 fill Muted #64748B Inter Regular 12 "Moodle / IAL"
            - text **Text** 86x16 fill Primary #263B53 Inter Regular 13 "Cancel import"
          - frame **Frame** 1044x16 [row gap 0 pad 0 justify space-between align start] stretch
            - text **Text** 156x16 fill Ink #202C3B Inter Regular 13 "Downloading course files"
            - text **Text** 43x15 fill Muted #64748B Inter Regular 12 "12 of 18"
          - frame **Frame** 1044x5 stretch radius 3 fill Selected #E8EEF4
            - rectangle **Rectangle** 675x5 at (0,0) radius 3 fill Primary #263B53
          - frame **Frame** 1044x78 [col gap 0 pad 0 justify start align start] stretch
            - frame **Frame** 1044x26 [row gap 10 pad 0 justify start align center] stretch
              - icon `check` 18x18 stroke Done #287865
              - text **Text** 886x15 fill Ink #202C3B Inter Regular 12 "01_2026_Uvod_a_slozitost.pdf"
              - text **Text** 120x15 fill Muted #64748B Inter Regular 12 right "Downloaded"
            - frame **Frame** 1044x26 [row gap 10 pad 0 justify start align center] stretch
              - icon `check` 18x18 stroke Done #287865
              - text **Text** 886x15 fill Ink #202C3B Inter Regular 12 "02_2026_ADT_seznamy.pdf"
              - text **Text** 120x15 fill Muted #64748B Inter Regular 12 right "Downloaded"
            - frame **Frame** 1044x26 [row gap 10 pad 0 justify start align center] stretch
              - icon `refresh-cw` 18x18 stroke Primary #263B53
              - text **Text** 886x15 fill Ink #202C3B Inter Regular 12 "03_2026_Zasobnik_fronta.pdf"
              - text **Text** 120x15 fill Muted #64748B Inter Regular 12 right "Downloading"
          - rectangle **Rectangle** 1044x1 stretch fill Line #DFE5EB
          - frame **Frame** 1044x15 [row gap 0 pad 0 justify space-between align start] stretch
            - text **Text** 266x15 fill Muted #64748B Inter Regular 12 "Existing notes, ratings and completion retained"
            - text **Text** 69x15 fill Primary #263B53 Inter Regular 12 "View details"
  - instance **Chrome / Status bar** 1440x28 → instance of `Chrome / Status bar`

## (b) Screen: 01 · Study graph & improved inspector

Study graph tab in the main pane plus the shared `Study / Item inspector` (348 px) on the right. Graph is absolutely positioned (no auto-layout) in an 808x490 canvas; node coordinates below are relative to that canvas.

Observed node diameter by rating: 3→30, 5→40/44, 6→48, 7→58 (selected, with 78 px ring), 8→56; unrated → 24-26 outlined in Attention. Section hubs are 42x42 rounded squares (radius 9). Course hub 64. A reasonable implementation is `d = 22 + 4.5 * rating` clamped to 28..60.

- frame **01 · Study graph & improved inspector** 1440x900 [col gap 0 pad 0 justify start align start] fill Surface #FFFFFF
  - instance **Chrome / Window bar** 1440x40 → instance of `Chrome / Window bar`
  - frame **Frame** 1440x832 [row gap 0 pad 0 justify start align start] stretch
    - instance **Chrome / Vault navigation** 284x832 → instance of `Chrome / Vault navigation`
    - frame **Graph pane** 808x832 [col gap 0 pad 0 justify start align start] fill-width stretch
      - frame **Frame** 808x46 [row gap 0 pad 0 justify start align center] stretch fill Chrome #F3F5F7
        - frame **Frame** 126x46 [row gap 0 pad 0 22 0 22 justify start align center] stretch
          - text **Text** 43x16 fill Muted #64748B Inter Regular 13 "IAL.md"
        - frame **Frame** 158x46 [row gap 0 pad 0 20 0 20 justify space-between align center] stretch fill Surface #FFFFFF
          - text **Text** 76x16 fill Ink #202C3B Inter Medium 13 "Study graph"
          - icon `x` 12x12 stroke Muted #64748B
      - frame **Frame** 808x102 [row gap 0 pad 26 32 20 32 justify space-between align center] stretch
        - frame **Frame** 206x56 [col gap 6 pad 0 justify start align start]
          - text **Text** 206x34 fill Ink #202C3B Inter Tight Semi Bold 28/34 "Your study map"
          - text **Text** 91x16 fill Muted #64748B Inter Regular 13 "IAL / Algoritmy"
        - frame **Frame** 100x36 [row gap 12 pad 0 12 0 12 justify start align center] radius 6 border 1px Line #DFE5EB
          - text **Text** 50x16 fill Primary #263B53 Inter Regular 13 "All work"
          - icon `chevron-down` 14x14 stroke Muted #64748B
      - frame **Graph controls** 808x44 [row gap 0 pad 0 32 0 32 justify space-between align center] stretch
        - frame **Frame** 222x15 [row gap 18 pad 0 justify start align center]
          - text **Text** 94x15 fill Primary #263B53 Inter Regular 12 "Size: Rating 1–10"
          - text **Text** 110x15 fill Muted #64748B Inter Regular 12 "Colour: Completion"
        - frame **Frame** 114x20 [row gap 8 pad 0 justify start align center]
          - text **Text** 72x15 fill Muted #64748B Inter Regular 12 "Attachments"
          - instance **Control / Switch off** 34x20 → instance of `Control / Switch off`
      - frame **Editable course graph** 808x490
        - frame **Graph / Section and item connections** 808x490 at (0,0)
          - vector **path 1** 589x367 stroke #CCD7E0 1.5px (edges)
        - frame **Graph / Editable nodes and labels** 808x490 at (0,0)
          - ellipse **IAL / Course hub** 64x64 at (372,208) fill Primary #263B53
          - text **IAL label** 40x24 at (390,230) fill Surface #FFFFFF Inter Semi Bold 17 "IAL"
          - rectangle **Přednášky / Section hub** 42x42 at (214,143) radius 9 fill Selected #E8EEF4 border 1px #9CACBD
          - text **Text** 100x24 at (193,201) fill Ink #202C3B Inter Semi Bold 14 "Přednášky"
          - rectangle **Domácí úlohy / Section hub** 42x42 at (569,301) radius 9 fill Selected #E8EEF4 border 1px #9CACBD
          - text **Text** 120x24 at (539,359) fill Ink #202C3B Inter Semi Bold 14 "Domácí úlohy"
          - rectangle **Projekty / Section hub** 42x42 at (252,361) radius 9 fill Selected #E8EEF4 border 1px #9CACBD
          - text **Text** 100x24 at (245,416) fill Ink #202C3B Inter Semi Bold 14 "Projekty"
          - ellipse **Úvod / Done / Rating 3** 30x30 at (103,47) fill Done #287865
          - text **Text** 20x24 at (111,51) fill Surface #FFFFFF Inter Regular 16 "✓"
          - text **Text** 70x24 at (101,88) fill Ink #202C3B Inter Regular 14 "Úvod"
          - ellipse **Selected node ring** 78x78 at (311,21) border 1.5px #A5B5C6
          - ellipse **Seznamy / Rating 7** 58x58 at (321,31) fill Primary #263B53
          - text **Text** 20x24 at (345,49) fill Surface #FFFFFF Inter Semi Bold 17 "7"
          - text **Text** 100x24 at (320,110) fill Ink #202C3B Inter Semi Bold 14 "Seznamy"
          - ellipse **Binární stromy / Rating 6** 48x48 at (87,251) fill Primary #263B53
          - text **Text** 120x24 at (65,313) fill Ink #202C3B Inter Regular 14 "Binární stromy"
          - ellipse **Zásobník a fronta / Rating 5** 40x40 at (448,117) fill Primary #263B53
          - text **Text** 140x24 at (412,172) fill Ink #202C3B Inter Regular 14 "Zásobník a fronta"
          - ellipse **Samostudium / Unrated** 24x24 at (158,346) border 1.5px Attention #A96B20
          - text **Text** 120x24 at (125,386) fill Attention #A96B20 Inter Regular 13 "Samostudium"
          - ellipse **1. domácí úloha / Rating 8** 56x56 at (672,212) fill Primary #263B53
          - text **Text** 150x24 at (646,283) fill Ink #202C3B Inter Regular 14 "1. domácí úloha"
          - ellipse **2. domácí úloha / Unrated** 26x26 at (652,394) border 1.5px Attention #A96B20
          - text **Text** 150x24 at (614,438) fill Attention #A96B20 Inter Regular 13 "2. domácí úloha"
          - ellipse **IFJ projekt / Done / Rating 5** 44x44 at (410,405) fill Done #287865
          - text **Text** 100x24 at (397,462) fill Ink #202C3B Inter Regular 14 "IFJ projekt"
      - frame **Graph legend** 808x78 [col gap 16 pad 16 32 16 32 justify start align start] stretch
        - frame **Frame** 744x15 [row gap 20 pad 0 justify start align center] stretch
          - frame **Frame** 66x15 [row gap 7 pad 0 justify start align center]
            - ellipse **Ellipse** 10x10 fill Primary #263B53
            - text **Text** 49x15 fill Muted #64748B Inter Regular 12 "To study"
          - frame **Frame** 79x15 [row gap 7 pad 0 justify start align center]
            - ellipse **Ellipse** 10x10 fill Done #287865
            - text **Text** 62x15 fill Muted #64748B Inter Regular 12 "Completed"
          - frame **Frame** 63x15 [row gap 7 pad 0 justify start align center]
            - ellipse **Ellipse** 10x10 border 1.5px Attention #A96B20
            - text **Text** 46x15 fill Muted #64748B Inter Regular 12 "Unrated"
          - frame **Frame** 85x15 [row gap 7 pad 0 justify start align center]
            - rectangle **Rectangle** 10x10 radius 2 fill Selected #E8EEF4 border 1px #9CACBD
            - text **Text** 68x15 fill Muted #64748B Inter Regular 12 "Section hub"
        - frame **Frame** 744x15 [row gap 0 pad 0 justify space-between align start] stretch
          - text **Text** 258x15 fill Muted #64748B Inter Regular 12 "Select a node to rate it or open its study note."
          - text **Text** 92x15 fill Primary #263B53 Inter Regular 12 "−   100%   +   Fit"
    - instance **Study / Item inspector** 348x832 → instance of `Study / Item inspector`
  - instance **Chrome / Status bar** 1440x28 → instance of `Chrome / Status bar`

## (b) Screen: 02 · Section hub — Linked study materials

Section hub note (`Přednášky.md`) rendered in the main pane: breadcrumb, backlink to the course note, title, linked-materials table with per-row status, rating and attachment button, further materials and the user's own notes. Right side = same item inspector instance.

- frame **02 · Section hub — Linked study materials** 1440x900 [col gap 0 pad 0 justify start align start] fill Surface #FFFFFF
  - instance **Chrome / Window bar** 1440x40 → instance of `Chrome / Window bar`
  - frame **Frame** 1440x832 [row gap 0 pad 0 justify start align start] stretch
    - instance **Chrome / Vault navigation** 284x832 → instance of `Chrome / Vault navigation`
    - frame **Reading pane** 808x832 [col gap 0 pad 0 justify start align start] fill-width stretch
      - frame **Frame** 808x46 [row gap 0 pad 0 justify start align center] stretch fill Chrome #F3F5F7
        - frame **Frame** 126x46 [row gap 0 pad 0 22 0 22 justify start align center] stretch
          - text **Text** 43x16 fill Muted #64748B Inter Regular 13 "IAL.md"
        - frame **Frame** 170x46 [row gap 0 pad 0 20 0 20 justify space-between align center] stretch fill Surface #FFFFFF
          - text **Text** 89x16 fill Ink #202C3B Inter Medium 13 "Přednášky.md"
          - icon `x` 12x12 stroke Muted #64748B
      - frame **Section note content** 808x786 [col gap 24 pad 28 40 24 40 justify start align start] fill-width stretch
        - frame **Section heading and course backlink** 728x131 [col gap 12 pad 0 justify start align start] stretch
          - frame **Frame** 728x15 [row gap 0 pad 0 justify space-between align start] stretch
            - text **Text** 181x15 fill Muted #64748B Inter Regular 12 "IAL / Přednášky / Přednášky.md"
            - text **Text** 95x15 fill Muted #64748B Inter Regular 12 "Reading view   ⋯"
          - frame **Frame** 152x17 [row gap 6 pad 0 justify start align center]
            - icon `arrow-left` 14x14 stroke Primary #263B53
            - text **Text** 132x17 fill Primary #263B53 Inter Regular 14 "Algoritmy — IAL.md"
          - text **Text** 172x40 fill Ink #202C3B Inter Tight Semi Bold 34/40 "Přednášky"
          - text **Text** 728x23 stretch fill Muted #64748B Inter Regular 15/23 "Studijní materiály podle původního rozpisu Moodle."
        - frame **Linked materials** 728x281 [col gap 12 pad 0 justify start align start] stretch
          - frame **Frame** 728x22 [row gap 0 pad 0 justify space-between align start] stretch
            - text **Text** 226x22 fill Ink #202C3B Inter Semi Bold 18 "Prezentace k přednáškám"
            - text **Text** 88x15 fill Muted #64748B Inter Regular 12 "3 files available"
          - rectangle **Rectangle** 728x1 stretch fill Line #DFE5EB
          - frame **Materials table** 728x206 [col gap 0 pad 0 justify start align start] stretch
            - frame **Frame** 728x26 [row gap 12 pad 0 8 0 8 justify start align center] stretch
              - frame **Frame** 22x1
              - text **Text** 510x15 fill Muted #64748B Inter Regular 12 "Study note"
              - text **Text** 64x15 fill Muted #64748B Inter Regular 12 center "Rating"
              - text **Text** 80x15 fill Muted #64748B Inter Regular 12 center "Attachment"
            - frame **Lecture 01 / Completed** 728x60 [row gap 12 pad 0 8 0 8 justify start align center] stretch
              - frame **Frame** 22x18 [row gap 0 pad 0 justify center align center]
                - icon `check` 18x18 stroke Done #287865
              - frame **Frame** 510x36 [col gap 4 pad 0 justify start align start] fill-width
                - text **Text** 185x17 fill Primary #263B53 Inter Medium 14 "01 · Úvod a časová složitost"
                - text **Text** 262x15 fill Muted #64748B Inter Regular 12 "Organizační informace, asymptotická složitost"
              - text **Text** 64x16 fill Ink #202C3B Inter Regular 13 center "3 / 10"
              - frame **Frame** 80x30 [row gap 0 pad 0 justify center align center] radius 5 border 1px Line #DFE5EB
                - text **Text** 58x15 fill Primary #263B53 Inter Regular 12 "Open PDF"
            - frame **Lecture 02 / Selected** 728x60 [row gap 12 pad 0 8 0 8 justify start align center] stretch radius 5 fill Selected #E8EEF4
              - frame **Frame** 22x18 [row gap 0 pad 0 justify center align center]
                - ellipse **Ellipse** 14x14 border 1.5px Primary #263B53
              - frame **Frame** 510x36 [col gap 4 pad 0 justify start align start] fill-width
                - text **Text** 123x17 fill Primary #263B53 Inter Semi Bold 14 "02 · ADT seznamy"
                - text **Text** 260x15 fill Muted #64748B Inter Regular 12 "Specifikace, implementace a použití seznamu"
              - text **Text** 64x16 fill Ink #202C3B Inter Regular 13 center "7 / 10"
              - frame **Frame** 80x30 [row gap 0 pad 0 justify center align center] radius 5 border 1px #A5B5C6
                - text **Text** 58x15 fill Primary #263B53 Inter Regular 12 "Open PDF"
            - frame **Lecture 03 / To study** 728x60 [row gap 12 pad 0 8 0 8 justify start align center] stretch
              - frame **Frame** 22x18 [row gap 0 pad 0 justify center align center]
                - ellipse **Ellipse** 14x14 border 1px #9CACBD
              - frame **Frame** 510x36 [col gap 4 pad 0 justify start align start] fill-width
                - text **Text** 147x17 fill Primary #263B53 Inter Medium 14 "03 · Zásobník a fronta"
                - text **Text** 211x15 fill Muted #64748B Inter Regular 12 "Operace nad ADT, implementace polí"
              - text **Text** 64x16 fill Ink #202C3B Inter Regular 13 center "5 / 10"
              - frame **Frame** 80x30 [row gap 0 pad 0 justify center align center] radius 5 border 1px Line #DFE5EB
                - text **Text** 58x15 fill Primary #263B53 Inter Regular 12 "Open PDF"
          - frame **Frame** 728x16 [row gap 0 pad 0 justify space-between align start] stretch
            - text **Text** 199x16 fill Primary #263B53 Inter Regular 13 "View full topic outline (12 topics)"
            - text **Text** 124x15 fill Muted #64748B Inter Regular 12 "Source order retained"
        - frame **Frame** 728x80 [col gap 12 pad 0 justify start align start] stretch
          - text **Text** 129x22 fill Ink #202C3B Inter Semi Bold 18 "Další materiály"
          - frame **Frame** 728x17 [row gap 12 pad 0 justify start align start] stretch
            - text **Text** 91x17 fill Primary #263B53 Inter Regular 14 "Samostudium"
            - text **Text** 46x15 fill Attention #A96B20 Inter Regular 12 "Unrated"
          - text **Text** 165x17 fill Primary #263B53 Inter Regular 14 "Diskuze k přednáškám ↗"
        - frame **Frame** 728x109 [col gap 12 pad 0 justify start align start] stretch
          - text **Text** 138x22 fill Ink #202C3B Inter Semi Bold 18 "Moje poznámky"
          - text **Text** 728x48 stretch fill Ink #202C3B Inter Regular 15/24 "U každého ADT si projít specifikaci, operace a jejich časovou složitost. Implementace procvičovat ve studijních poznámkách."
          - text **Text** 324x15 fill Muted #64748B Inter Regular 12 "Section hub links IAL.md to its study notes and materials."
    - instance **Study / Item inspector** 348x832 → instance of `Study / Item inspector`
  - instance **Chrome / Status bar** 1440x28 → instance of `Chrome / Status bar`

## (b) Screen: 04 · Connection, checks-off & import result states

State board (frame is **hidden** in the file; documentation only, not a screen). Two connection cards (remembered session / session expired) and two result cards (remote checks disabled / import completed with file failures), plus a design-contract footnote.

- frame **04 · Connection, checks-off & import result states** 1440x900 [col gap 24 pad 48 48 48 48 justify start align start] fill Chrome #F3F5F7
  - frame **Frame** 1344x63 [row gap 0 pad 0 justify space-between align center] stretch
    - frame **Frame** 564x63 [col gap 10 pad 0 justify start align start]
      - text **Text** 564x36 fill Ink #202C3B Inter Tight Semi Bold 30/36 "Keep local study available in every state."
      - text **Text** 462x17 fill Muted #64748B Inter Regular 14 "FIT Tracker / Connection recovery, optional checks and import results"
    - text **Text** 98x15 fill Muted #64748B Inter Regular 12 "Interaction states"
  - frame **Connection states** 1344x265 [row gap 24 pad 0 justify start align start] stretch
    - frame **Remembered session** 660x265 [col gap 18 pad 24 24 24 24 justify start align start] fill-width radius 8 fill Surface #FFFFFF border 1px Line #DFE5EB
      - frame **Frame** 612x18 [row gap 8 pad 0 justify start align center] stretch
        - icon `check` 18x18 stroke Done #287865
        - text **Text** 104x16 fill Done #287865 Inter Regular 13 "Session restored"
      - text **Text** 169x28 fill Ink #202C3B Inter Tight Semi Bold 23 "Ready to import"
      - text **Text** 612x46 stretch fill Muted #64748B Inter Regular 14/23 "Your remembered Moodle session is still valid. The start page opens directly to your course menu."
      - frame **Frame** 612x38 [row gap 0 pad 0 justify center align center] stretch radius 6 fill Primary #263B53
        - text **Text** 102x16 fill Surface #FFFFFF Inter Medium 13 "Choose courses"
      - text **Text** 289x15 fill Muted #64748B Inter Regular 12 "Disconnect clears the locally remembered session."
    - frame **Session expired** 660x265 [col gap 18 pad 24 24 24 24 justify start align start] fill-width radius 8 fill Surface #FFFFFF border 1px Line #DFE5EB
      - frame **Frame** 612x18 [row gap 8 pad 0 justify start align center] stretch
        - icon `circle-alert` 18x18 stroke Attention #A96B20
        - text **Text** 98x16 fill Attention #A96B20 Inter Regular 13 "Session expired"
      - text **Text** 348x28 fill Ink #202C3B Inter Tight Semi Bold 23 "Reconnect to fetch more material"
      - text **Text** 612x46 stretch fill Muted #64748B Inter Regular 14/23 "Your local folders, notes and study controls stay available. Sign in again to check Moodle or import updates."
      - frame **Frame** 612x38 [row gap 0 pad 0 justify center align center] stretch radius 6 fill Primary #263B53
        - text **Text** 104x16 fill Surface #FFFFFF Inter Medium 13 "Log in to Moodle"
      - text **Text** 272x15 fill Muted #64748B Inter Regular 12 "Opens the VUT sign-in web tab inside Obsidian."
  - frame **Update and result states** 1344x307 [row gap 24 pad 0 justify start align start] stretch
    - frame **Remote checks disabled** 660x297 [col gap 16 pad 24 24 24 24 justify start align start] fill-width radius 8 fill Surface #FFFFFF border 1px Line #DFE5EB
      - frame **Frame** 612x21 [row gap 0 pad 0 justify space-between align center] stretch
        - text **Text** 244x21 fill Ink #202C3B Inter Semi Bold 17 "Check for unfetched changes"
        - instance **Control / Switch off** 34x20 → instance of `Control / Switch off`
      - text **Text** 612x21 stretch fill Muted #64748B Inter Regular 13/21 "Off · Local update times are still shown. Remote changes are not checked automatically."
      - rectangle **Rectangle** 612x1 stretch fill Line #DFE5EB
      - frame **Frame** 612x38 [row gap 0 pad 0 justify space-between align center] stretch
        - text **Text** 92x16 fill Ink #202C3B Inter Medium 13 "IAL · Algoritmy"
        - text **Text** 72x15 fill Muted #64748B Inter Regular 12 "Today, 10:42"
        - text **Text** 72x15 fill Muted #64748B Inter Regular 12 "Not checked"
      - frame **Frame** 612x38 [row gap 0 pad 0 justify space-between align center] stretch
        - text **Text** 125x16 fill Ink #202C3B Inter Regular 13 "IFJ · Formální jazyky"
        - text **Text** 74x15 fill Muted #64748B Inter Regular 12 "03 Oct, 18:21"
        - text **Text** 72x15 fill Muted #64748B Inter Regular 12 "Not checked"
      - text **Text** 64x15 fill Primary #263B53 Inter Regular 12 "Check now"
      - text **Text** 612x19 stretch fill Muted #64748B Inter Regular 12/19 "A one-off check does not enable automatic checking or download files."
    - frame **Import completed with file failures** 660x307 [col gap 16 pad 24 24 24 24 justify start align start] fill-width radius 8 fill Surface #FFFFFF border 1px Line #DFE5EB
      - frame **Frame** 612x28 [row gap 0 pad 0 justify space-between align center] stretch
        - text **Text** 178x28 fill Ink #202C3B Inter Tight Semi Bold 23 "Course imported"
        - text **Text** 120x15 fill Attention #A96B20 Inter Regular 12 "2 files need attention"
      - text **Text** 612x46 stretch fill Muted #64748B Inter Regular 14/23 "Notes and 16 files are ready. Failed files keep their source links and can be reviewed individually."
      - frame **Frame** 612x68 [col gap 12 pad 12 0 12 0 justify start align start] stretch
        - frame **Frame** 612x16 [row gap 0 pad 0 justify space-between align start] stretch
          - text **Text** 71x16 fill Ink #202C3B Inter Regular 13 "priklady.zip"
          - text **Text** 84x15 fill Attention #A96B20 Inter Regular 12 "Access denied"
        - frame **Frame** 612x16 [row gap 0 pad 0 justify space-between align start] stretch
          - text **Text** 68x16 fill Ink #202C3B Inter Regular 13 "cviceni.pdf"
          - text **Text** 103x15 fill Muted #64748B Inter Regular 12 "Request timed out"
      - frame **Frame** 612x38 [row gap 10 pad 0 justify start align start] stretch
        - frame **Frame** 301x38 [row gap 0 pad 0 justify center align center] fill-width stretch radius 6 fill Primary #263B53
          - text **Text** 80x16 fill Surface #FFFFFF Inter Medium 13 "Open course"
        - frame **Frame** 301x38 [row gap 0 pad 0 justify center align center] fill-width stretch radius 6 border 1px Line #DFE5EB
          - text **Text** 93x16 fill Primary #263B53 Inter Regular 13 "Review failures"
      - text **Text** 340x15 fill Muted #64748B Inter Regular 12 "Last local update changes only after successful publication."
  - text **Text** 1344x20 stretch fill Muted #64748B Inter Regular 12/20 "Design contract: TOML owns ratings and completion. Notes expose those values for the graph. Remembered authentication stays outside the vault. Remote-check results show detected changes, not a guarantee about every remote file."

## (b) Component page: Design system / Workspace components

Component sheet (frame is **hidden** in the file). Contains the 7 main components (SYMBOLs) reused by every screen. Instances in screens carry no overrides except the Primary button label.

- frame **Design system / Workspace components** 1488x2055 [col gap 24 pad 24 24 24 24 justify start align start] fill Chrome #F3F5F7
  - text **Text** 402x29 fill Ink #202C3B Inter Tight Semi Bold 24 "FIT Tracker · Workspace components"
  - symbol **Chrome / Window bar** 1440x40 [row gap 0 pad 0 18 0 18 justify space-between align center] fill Chrome #F3F5F7
    - frame **Frame** 103x16 [row gap 8 pad 0 justify start align center]
      - icon `network` 16x16 stroke Primary #263B53
      - text **Text** 79x15 fill Muted #64748B Inter Regular 12 "uni / Obsidian"
    - text **Text** 65x15 fill Muted #64748B Inter Regular 12 "FIT Tracker"
    - frame **Frame** 73x17 [row gap 20 pad 0 justify start align center]
      - text **Text** 10x17 fill Muted #64748B Inter Regular 14 "−"
      - text **Text** 11x15 fill Muted #64748B Inter Regular 12 "□"
      - icon `x` 12x12 stroke Muted #64748B
  - symbol **Chrome / Status bar** 1440x28 [row gap 0 pad 0 18 0 18 justify space-between align center] fill Chrome #F3F5F7
    - text **Text** 143x13 fill Muted #64748B Inter Regular 11 "Local files · Changes saved"
    - text **Text** 172x13 fill Muted #64748B Inter Regular 11 "FIT Tracker · Subject-local TOML"
  - symbol **Control / Primary button** 112x38 [row gap 0 pad 0 16 0 16 justify center align center] radius 6 fill Primary #263B53
    - text **Text** 80x16 fill Surface #FFFFFF Inter Medium 13 "Open course"
  - symbol **Control / Switch on** 34x20 [row gap 0 pad 0 3 0 3 justify end align center] radius 10 fill Done #287865
    - ellipse **Ellipse** 14x14 fill Surface #FFFFFF
  - symbol **Control / Switch off** 34x20 [row gap 0 pad 0 3 0 3 justify start align center] radius 10 fill Line #DFE5EB
    - ellipse **Ellipse** 14x14 fill Surface #FFFFFF
  - symbol **Chrome / Vault navigation** 284x832 [row gap 0 pad 0 justify start align start] fill Chrome #F3F5F7
    - frame **Frame** 48x832 [col gap 24 pad 22 0 0 0 justify start align center] stretch border 1px Line #DFE5EB
      - icon `panel-left` 19x19 stroke Muted #64748B
      - icon `search` 19x19 stroke Muted #64748B
      - icon `network` 19x19 stroke Muted #64748B
      - frame **Frame** 32x32 [row gap 0 pad 0 justify center align center] radius 6 fill Primary #263B53
        - icon `house` 18x18 stroke Surface #FFFFFF
      - frame **Frame** 1x543 fill-width
      - icon `settings-2` 18x18 stroke Muted #64748B
      - frame **Frame** 1x16
    - frame **Frame** 236x832 [col gap 8 pad 20 12 20 12 justify start align start] stretch
      - frame **Frame** 212x24 [row gap 0 pad 0 6 0 6 justify space-between align center] stretch
        - text **Text** 21x17 fill Ink #202C3B Inter Semi Bold 14 "uni"
        - text **Text** 11x20 fill Muted #64748B Inter Regular 16 "⋯"
      - frame **Frame** 212x34 [row gap 9 pad 0 10 0 10 justify start align center] stretch radius 6 fill Surface #FFFFFF border 1px Line #DFE5EB
        - icon `search` 15x15 stroke Muted #64748B
        - text **Text** 80x16 fill Muted #64748B Inter Regular 13 "Find a note…"
      - frame **Home navigation** 212x36 [row gap 9 pad 0 9 0 9 justify start align center] stretch
        - icon `house` 16x16 stroke Primary #263B53
        - text **Text** 109x16 fill Primary #263B53 Inter Medium 13 "Study workspace"
      - rectangle **Rectangle** 212x1 stretch fill Line #DFE5EB
      - frame **Frame** 212x438 [col gap 3 pad 8 0 0 0 justify start align start] stretch
        - frame **Frame** 212x32 [row gap 8 pad 0 6 0 6 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "⌄"
          - text **Text** 71x16 fill Ink #202C3B Inter Regular 13 "2026–2027"
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 18 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "⌄"
          - text **Text** 41x16 fill Ink #202C3B Inter Regular 13 "Winter"
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 30 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "⌄"
          - text **Text** 89x16 fill Ink #202C3B Inter Semi Bold 13 "IAL–Algoritmy"
        - frame **Frame** 212x32 [row gap 0 pad 0 0 0 54 justify start align center] stretch
          - text **Text** 43x16 fill Primary #263B53 Inter Regular 13 "IAL.md"
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 42 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "⌄"
          - text **Text** 65x16 fill Ink #202C3B Inter Regular 13 "Přednášky"
        - frame **Frame** 212x32 [row gap 0 pad 0 0 0 65 justify start align center] stretch
          - text **Text** 81x15 fill Muted #64748B Inter Regular 12 "Přednášky.md"
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 54 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "›"
          - text **Text** 64x15 fill Ink #202C3B Inter Regular 12 "Prezentace"
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 54 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "›"
          - text **Text** 78x15 fill Ink #202C3B Inter Regular 12 "Samostudium"
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 42 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "›"
          - text **Text** 84x16 fill Ink #202C3B Inter Regular 13 "Domácí úlohy"
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 42 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "›"
          - text **Text** 51x16 fill Ink #202C3B Inter Regular 13 "Projekty"
        - frame **Frame** 212x10 stretch
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 30 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "›"
          - text **Text** 121x16 fill Ink #202C3B Inter Regular 13 "IFJ–Formální jazyky"
        - frame **Frame** 212x32 [row gap 8 pad 0 0 0 30 justify start align center] stretch
          - text **Text** 12x16 fill Muted #64748B Inter Regular 13 "›"
          - text **Text** 122x16 fill Ink #202C3B Inter Regular 13 "INP–Návrh počítačů"
  - symbol **Study / Item inspector** 348x832 [col gap 0 pad 0 justify start align start] fill Surface #FFFFFF border 1px Line #DFE5EB
    - frame **Frame** 348x46 [row gap 0 pad 0 20 0 20 justify space-between align center] stretch
      - text **Text** 77x17 fill Ink #202C3B Inter Semi Bold 14 "FIT Tracker"
      - icon `settings-2` 17x17 stroke Muted #64748B
    - rectangle **Rectangle** 348x1 stretch fill Line #DFE5EB
    - frame **Subject summary** 348x264 [col gap 12 pad 20 20 20 20 justify start align start] stretch
      - frame **Frame** 308x15 [row gap 0 pad 0 justify space-between align start] stretch
        - text **Text** 126x15 fill Muted #64748B Inter Regular 12 "2026–2027 / Winter ⌄"
        - text **Text** 107x15 fill Done #287865 Inter Regular 12 "Moodle connected"
      - frame **Frame** 308x50 [col gap 4 pad 0 justify start align start] stretch
        - text **Text** 37x29 fill Ink #202C3B Inter Tight Semi Bold 24 "IAL"
        - text **Text** 64x17 fill Muted #64748B Inter Regular 14 "Algoritmy"
      - frame **Frame** 308x16 [row gap 0 pad 0 justify space-between align start] stretch
        - text **Text** 94x16 fill Ink #202C3B Inter Regular 13 "Rated progress"
        - text **Text** 30x16 fill Ink #202C3B Inter Semi Bold 13 "68%"
      - frame **Frame** 308x5 stretch radius 3 fill Selected #E8EEF4
        - rectangle **Rectangle** 209x5 at (0,0) radius 3 fill Done #287865
      - text **Text** 182x15 fill Attention #A96B20 Inter Regular 12 "5 unrated contributors excluded"
      - frame **Frame** 308x15 [row gap 6 pad 0 justify start align center] stretch
        - icon `clock` 13x13 stroke Muted #64748B
        - text **Text** 153x15 fill Muted #64748B Inter Regular 12 "Local update: Today, 10:42"
      - frame **Frame** 308x36 [row gap 8 pad 0 justify start align start] stretch
        - frame **Frame** 150x36 [row gap 0 pad 0 justify center align center] fill-width stretch radius 6 border 1px Line #DFE5EB
          - text **Text** 80x16 fill Primary #263B53 Inter Regular 13 "Open course"
        - frame **Frame** 150x36 [row gap 0 pad 0 justify center align center] fill-width stretch radius 6 border 1px Line #DFE5EB
          - text **Text** 96x16 fill Primary #263B53 Inter Regular 13 "Import / refresh"
    - rectangle **Rectangle** 348x1 stretch fill Line #DFE5EB
    - frame **Selected item** 348x244 [col gap 14 pad 20 20 20 20 justify start align start] stretch
      - frame **Frame** 308x49 [col gap 6 pad 0 justify start align start] stretch
        - text **Text** 149x15 fill Muted #64748B Inter Regular 12 "Selected item / Přednášky"
        - text **Text** 149x28 fill Ink #202C3B Inter Tight Semi Bold 23 "ADT seznamy"
      - frame **Frame** 308x53 [col gap 9 pad 0 justify start align start] stretch
        - frame **Frame** 308x16 [row gap 0 pad 0 justify space-between align start] stretch
          - text **Text** 109x16 fill Ink #202C3B Inter Regular 13 "Complexity rating"
          - text **Text** 31x15 fill Primary #263B53 Inter Semi Bold 12 "7 / 10"
        - frame **Complexity slider / 1–10 / Value 7** 308x28 [row gap 8 pad 0 justify start align center] stretch
          - text **Text** 12x15 fill Muted #64748B Inter Regular 12 "1"
          - frame **Slider track / Integer steps** 262x28 fill-width
            - rectangle **Track** 244x4 at (9,12) radius 2 fill Line #DFE5EB
            - rectangle **Rated portion / 7** 163x4 at (9,12) radius 2 fill Primary #263B53
            - ellipse **Drag handle / Current rating 7** 18x18 at (163,5) fill Surface #FFFFFF border 2px Primary #263B53
          - text **Text** 18x15 fill Muted #64748B Inter Regular 12 "10"
      - frame **Frame** 308x22 [row gap 0 pad 0 justify space-between align center] stretch
        - text **Text** 68x16 fill Ink #202C3B Inter Regular 13 "Completed"
        - instance **Control / Switch off** 34x20 → instance of `Control / Switch off`
      - frame **Frame** 308x38 [row gap 8 pad 0 justify center align center] stretch radius 6 fill Primary #263B53
        - icon `file-text` 15x15 stroke Surface #FFFFFF
        - text **Text** 103x16 fill Surface #FFFFFF Inter Medium 13 "Open study note"
    - rectangle **Rectangle** 348x1 stretch fill Line #DFE5EB
    - frame **Subtasks** 348x168 [col gap 6 pad 10 20 10 20 justify start align start] stretch
      - frame **Frame** 308x16 [row gap 0 pad 0 justify space-between align start] stretch
        - text **Text** 59x16 fill Ink #202C3B Inter Semi Bold 13 "Subtasks"
        - text **Text** 87x15 fill Muted #64748B Inter Regular 12 "1 of 3 complete"
      - frame **Frame** 308x31 [row gap 10 pad 0 justify start align center] stretch
        - frame **Frame** 17x17 [row gap 0 pad 0 justify center align center] radius 3 fill Done #287865
          - icon `check` 13x13 stroke Surface #FFFFFF
        - text **Text** 239x16 fill Muted #64748B Inter Regular 13 "Specifikace ADT"
        - text **Text** 22x15 fill Muted #64748B Inter Regular 12 right "2"
      - frame **Frame** 308x31 [row gap 10 pad 0 justify start align center] stretch
        - rectangle **Rectangle** 17x17 radius 3 border 1px #9CACBD
        - text **Text** 239x16 fill Ink #202C3B Inter Regular 13 "Implementace seznamu"
        - text **Text** 22x15 fill Muted #64748B Inter Regular 12 right "3"
      - frame **Frame** 308x31 [row gap 10 pad 0 justify start align center] stretch
        - rectangle **Rectangle** 17x17 radius 3 border 1px #9CACBD
        - text **Text** 239x16 fill Ink #202C3B Inter Regular 13 "Procvičit operace"
        - text **Text** 22x15 fill Muted #64748B Inter Regular 12 right "2"
      - text **Text** 168x15 fill Muted #64748B Inter Regular 12 "Rated subtask progress: 29%"
    - frame **Item actions** 348x93 [col gap 10 pad 8 20 8 20 justify start align start] stretch
      - text **Text** 89x16 fill Primary #263B53 Inter Regular 13 "+ Add subtask"
      - frame **Frame** 308x15 [row gap 20 pad 0 justify start align start] stretch
        - text **Text** 58x15 fill Primary #263B53 Inter Regular 12 "Open PDF"
        - text **Text** 100x15 fill Muted #64748B Inter Regular 12 "View in Moodle ↗"
      - rectangle **Rectangle** 308x1 stretch fill Line #DFE5EB
      - frame **Frame** 308x15 [row gap 6 pad 0 justify start align center] stretch
        - icon `check` 13x13 stroke Done #287865
        - text **Text** 100x15 fill Muted #64748B Inter Regular 12 "Saved to IAL.toml"

## (c) Component inventory

### Main components (SYMBOLs)

| Component | Size | Spec |
|---|---|---|
| `Chrome / Window bar` | 1440x40 | Chrome fill; row, pad 0 18, space-between. Left: icon `network` 16 (Primary) + "uni / Obsidian" (Muted 12). Centre: "FIT Tracker". Right: "−", "□", icon `x`. Obsidian provides this; do not reimplement. |
| `Chrome / Status bar` | 1440x28 | Chrome fill; "Local files · Changes saved" left, "FIT Tracker · Subject-local TOML" right, Inter 11 Muted. Implement via `addStatusBarItem()` (right text only). |
| `Chrome / Vault navigation` | 284x832 | 48 px ribbon (icons panel-left, search, network, active `house` in 32x32 Primary square radius 6, settings-2) + 236 px file explorer (vault "uni", search "Find a note…", "Study workspace" nav link, tree 2026–2027 › Winter › IAL–Algoritmy › IAL.md, Přednášky…). Obsidian provides this; only the ribbon icon (`addRibbonIcon('house', 'Study workspace', …)`) is ours. |
| `Control / Primary button` | auto x 38 | Primary fill, radius 6, pad 0 16, centered; label Inter Medium 13 Surface. Text prop `Label` (default "Open course"). Used labels: "Log in to Moodle", "Import", "Choose courses", "Open study note" (with `file-text` icon, gap 8), "Open course". |
| `Control / Switch on` | 34x20 | Track Done #287865 radius 10, pad 3, knob 14 Surface aligned end. |
| `Control / Switch off` | 34x20 | Track Line #DFE5EB, knob aligned start. |
| `Study / Item inspector` | 348x832 | See screen 01/02 instance and component page listing. Sections: header (46), Subject summary, Selected item, Subtasks, Item actions, separated by 1 px Line dividers. |

### Buttons

| Variant | Spec | States in design |
|---|---|---|
| Primary | Primary fill, Surface text Medium 13, h 38, radius 6 | default only |
| Secondary / outline | transparent, border 1 Line, Primary text Regular 13, h 36-38, radius 6 | default ("Open course", "Import / refresh", "Review failures") |
| Outline emphasised | border 1 #A5B5C6, Primary Medium 13, icon `folder` 15, gap 8 | "Choose local folder" |
| Attachment (table) | 80x30, border 1 Line radius 5, Primary 12 "Open PDF" | default; selected row uses border #A5B5C6 |
| Text link | Primary 12-13 no underline | "Browse subjects", "Cancel import", "View details", "+ Add subtask", "Check now", "Import options ⌄" |
| External link | Muted or Primary + " ↗" | "View in Moodle ↗", "Diskuze k přednáškám ↗" |
| Dropdown | border 1 Line radius 6, pad 0 12, gap 12, text 13 + `chevron-down` 14 Muted | "2026–2027 / Winter" (h 38), "All work" (h 36) |

### Switches

On (Done track, knob right) / Off (Line track, knob left). Used for: "Check for unfetched changes" (on in 03, off in 04), "Completed" (off in inspector), "Attachments" (off in graph controls).

### Slider — `Complexity slider / 1–10 / Value 7`

308x28 row gap 8: min label "1" (Muted 12) · track frame (fill-width, 262) · max label "10". Track: 4 px Line radius 2 inset 9 px each side; filled portion Primary up to value; handle 18x18 circle Surface with 2 px Primary inside border centred on value. Integer steps 1..10. Header row: "Complexity rating" (Ink 13) / "7 / 10" (Primary Semi Bold 12).

### Checkboxes

| State | Spec |
|---|---|
| Checked (Primary) | 16-17 px, radius 3, Primary fill, white `check` icon 12-13 — select-all, course selected, "Remember this device" |
| Checked (Done) | 17 px, Done fill — completed subtask (label turns Muted) |
| Unchecked | 16-17 px, radius 3, border 1 #9CACBD, no fill |

### Status indicators / pills

| Kind | Spec | Strings |
|---|---|---|
| Source pill | pad 4 8, radius 4, Selected fill, Primary 12 | "Local folder" |
| Connection dot + text | 6 px Done dot, gap 6, Done 12; trailing Muted link | "Connected · Remembered", "Disconnect" |
| Plain status text | 12 px coloured by meaning | Done: "Moodle connected", "None detected"; Attention: "2 new materials" (Medium), "Unrated", "5 unrated contributors excluded", "2 files need attention", "Access denied"; Muted: "Not connected", "Not local yet", "Not checked", "Request timed out" |
| Status header with icon | icon 18 + text 13, gap 8 | `check` Done "Session restored"; `circle-alert` Attention "Session expired" |
| Row status icon | 18 px | `check` Done = done/downloaded; `refresh-cw` Primary = in progress |
| Lecture status (table) | 22x18 cell | `check` Done = completed; 14 px ring 1.5 Primary = selected; 14 px ring 1 #9CACBD = to study |
| Graph legend | 10 px swatch + 12 Muted, gap 7, items gap 20 | Primary dot "To study", Done dot "Completed", Attention ring "Unrated", Selected square w/ #9CACBD border "Section hub" |

### Progress bars

5 px tall, radius 3, track Selected, fill Primary (import progress) or Done (rated progress). Examples: 670/1044 (42 of 64 files), 675/1044 (12 of 18), 209/308 (68 %).

### Tables

| Table | Columns | Row |
|---|---|---|
| Moodle course table | checkbox 20 · course (fill, title 13 + code 11 Muted, gap 4) · "Local update" 94 · "Unfetched changes" 104; gap 10, pad 0 8 | 52-54 tall; selected row Selected fill radius 5 and Primary Semi Bold title; header row 22 tall Muted 11 with select-all checkbox + "Select all with changes" (Primary Medium 12) |
| Import activity list | status icon 18 · path (fill, Ink 12-13) · status 120-150 right-aligned Muted 12; gap 10 | 26-31 tall, no dividers |
| Materials table | status 22 · Study note (fill, title 14 Medium/Semi Bold Primary + description 12 Muted) · Rating 64 centred · Attachment 80; gap 12, pad 0 8 | header 26 (Muted 12); rows 60; selected row Selected fill radius 5 |
| Remote checks list | name · local update · check status, space-between | 38 tall |
| Failure list | file name Ink 13 · reason 12 right | 16 tall, gap 12, pad 12 0 |

### Tabs

Tab strip 46 tall Chrome fill; active tab Surface fill, Ink Medium 13 + `x` 12, pad 0 20-22; inactive tab no fill, Muted Regular 13. Trailing `plus` icon. Obsidian provides this.

## (d) Mapping to Obsidian surfaces

| Design region | Obsidian surface | Implementation notes |
|---|---|---|
| Window bar, status bar, ribbon, file explorer, tab strip | Native Obsidian chrome | Not implemented. Add ribbon icon `house` → open start view; optional status-bar item "FIT Tracker · Subject-local TOML". |
| 00 / 03 "Start pane" (heading, Import sources, Import activity) | Main pane **`ItemView`** (`VIEW_TYPE_FIT_START`, display text "FIT Tracker", icon `house`) | Content padding 28 32 24 32. Cards = CSS grid `1.445fr 1fr` gap 24 collapsing to one column below ~900 px. Semester dropdown = `DropdownComponent`. |
| 00 "Moodle login panel" → "Log in to Moodle" | Opens a Moodle sign-in **web view tab** (Obsidian web viewer / `WorkspaceLeaf` with webview) | After login the same card re-renders as 03 "Moodle course menu". "Remember this device" = checkbox stored outside the vault. |
| 00 / 03 "Local folder panel" → "Choose local folder" | Native folder picker or **`FuzzySuggestModal<TFolder>`** | "Browse subjects" opens a suggest modal of subject folders. |
| 03 "Import options ⌄" | Inline disclosure or **`Modal`** | — |
| Import activity card | Inline in start `ItemView`; optionally mirrored as `Notice` on finish | "View details" → **`Modal`** with full log. "Cancel import" aborts. |
| 01 "Graph pane" | Main pane **`ItemView`** (`VIEW_TYPE_FIT_GRAPH`, tab "Study graph", icon `network`) | Render SVG/canvas; controls row = `DropdownComponent` ("All work") + `ToggleComponent` (Attachments). Zoom controls "−   100%   +   Fit". |
| 02 "Reading pane" (section hub) | Ordinary **MarkdownView** of `Přednášky.md` (reading view) | Materials table/backlink are generated Markdown (or a `registerMarkdownCodeBlockProcessor` block); row click selects the item in the inspector. |
| `Study / Item inspector` | Right sidebar **`ItemView`** (`VIEW_TYPE_FIT_INSPECTOR`, `workspace.getRightLeaf(false)`), 348 px | Sections stacked with 1 px dividers. Slider = `SliderComponent` (1..10 step 1, dynamic tooltip); Completed = `ToggleComponent`; subtasks = checkboxes (`.task-list-item-checkbox` look); "Open study note" = `ButtonComponent.setCta()`; settings-2 icon → plugin settings tab. "Saved to IAL.toml" confirmation row. |
| 04 state cards | Variants of the start `ItemView` cards (session restored/expired) and a result **`Modal`** ("Course imported" + "Review failures") | "Review failures" → `Modal` listing failed files with source links. |
| Settings (settings-2 icon) | **`PluginSettingTab`** | "Check for unfetched changes" toggle also exposed here. |

### Suggested Obsidian CSS variable mapping

Prefer Obsidian theme variables so dark mode and community themes work; fall back to the design hex only in a `.theme-light` override if exact matching is required.

| Design token | Obsidian variable | Design hex |
|---|---|---|
| Surface | `--background-primary` | #FFFFFF |
| Chrome | `--background-secondary` | #F3F5F7 |
| Line | `--background-modifier-border` | #DFE5EB |
| Ink | `--text-normal` | #202C3B |
| Muted | `--text-muted` | #64748B |
| Primary | `--interactive-accent` (buttons/fills), `--text-accent` (links) | #263B53 |
| Text on Primary | `--text-on-accent` | #FFFFFF |
| Selected | `--background-modifier-hover` / `--background-secondary-alt` (rows), `--background-modifier-active-hover` | #E8EEF4 |
| Done | `--color-green` (text: `--text-success`) | #287865 |
| Attention | `--color-orange` (text: `--text-warning`) | #A96B20 |
| #9CACBD | `--background-modifier-border-hover` / `--checkbox-border-color` | #9CACBD |
| #A5B5C6 | `--background-modifier-border-focus` | #A5B5C6 |
| #CCD7E0 | `--graph-line` | #CCD7E0 |
| Radius 6 / 8 / 4 | `--button-radius` (or `--radius-s`) / `--radius-m` / `--radius-s` | — |
| Switch | `--toggle-*` (Obsidian `.checkbox-container`) | — |
| Inter / Inter Tight | `--font-interface` / `--h1-font`… (`--font-text` for note body) | — |
| 13 / 12 / 11 px | `--font-ui-small` (13), `--font-ui-smaller` (12), `--font-smallest` (11) | — |
| 14 / 18 / 23-34 px | `--font-ui-medium`, `--font-ui-large`, `--h2-size`/`--h1-size` | — |
| Spacing 4/8/12/16/20/24/32 | `--size-4-1`, `--size-4-2`, `--size-4-3`, `--size-4-4`, `--size-4-5`, `--size-4-6`, `--size-4-8` | — |

Recommended plugin-scoped aliases (define on `.fit-tracker` root):

```css
.fit-tracker {
  --fit-surface: var(--background-primary);
  --fit-chrome: var(--background-secondary);
  --fit-line: var(--background-modifier-border);
  --fit-line-strong: var(--background-modifier-border-hover);
  --fit-ink: var(--text-normal);
  --fit-muted: var(--text-muted);
  --fit-primary: var(--interactive-accent);
  --fit-selected: var(--background-modifier-hover);
  --fit-done: var(--color-green);
  --fit-attention: var(--color-orange);
  --fit-graph-edge: var(--graph-line);
  --fit-radius-card: var(--radius-m);   /* 8 */
  --fit-radius-control: var(--radius-s); /* 4-6 */
}
```
