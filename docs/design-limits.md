# Where the design limits come from

Deir measures every design against the same numbers, for every project. They come from published standards and design systems, not
from one person's taste. The numbers are in `packages/core/data/dod.yaml` (`design.type`); what each one refuses is in the
[overview](overview.md).

## Accessibility

| Limit | Source |
| --- | --- |
| Contrast 4.5:1, large text 3:1 | [WCAG 2.2, 1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum) |
| Targets of 24 x 24 px, with room around a smaller one, links in a sentence and the browser's own controls free | [WCAG 2.2, 2.5.8](https://www.w3.org/TR/WCAG22/#target-size-minimum) |
| 44 x 44 px on a phone (a note) | [WCAG 2.2, 2.5.5](https://www.w3.org/TR/WCAG22/#target-size-enhanced), and Apple's guidelines |
| No sideways scrolling at 320 px, tables apart | [WCAG 2.2, 1.4.10](https://www.w3.org/TR/WCAG22/#reflow) |
| No space between Arabic letters | [CSS Text 3](https://www.w3.org/TR/css-text-3/#letter-spacing-property), on cursive scripts; the UAE design system |

## Text sizes

The ranges are Deir's choice from what these systems publish (read in January 2027). No standard sets them.

| System | Large headings | Ordinary page headings | Body text |
| --- | --- | --- | --- |
| Material Design 3 | 57, 45, 36 | 32, 28, 24 | 16 on 24, 14 on 20 |
| Fluent 2, web | 68 | 40, 32, 28, 24 | 14 on 20 |
| Carbon | 42 on a phone, up to 76 | 32, 28, 20 | 14 on 20 |
| GOV.UK | 80 (exceptional) | 48, 36; 32, 27 on a phone | 19; 16 on a phone |
| UAE design system (Arabic and English alike) | 58 | 48, 40, 34; 34 on a phone | 16, line height 1.5 |
| Dubai design system (Arabic and English alike) | 68; 44 on a phone | 48, 40; 36, 30 on a phone | 16 on 24; 14 on 20 on a phone |
| Apple, phone | 34 | | 17 |

They do not all agree. Dubai's phone sizes are a little larger for headings and smaller for body text than Deir's limits, and it
sets a small letter-spacing for both languages, which Deir refuses in Arabic. When your organization follows such a system, write its sizes
in the project's type rules: they win over Deir's. `deir design allow <limit>` opens any other limit.

Three are rules of thumb of Deir's own: a later heading is at most 80% or 85% of the main one, a heading has twice as much space above
as below, and large headings fill at most 10% of the page (a note).
