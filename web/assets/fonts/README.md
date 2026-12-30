# Fonts for generated images

Used only by `lib/og-card.tsx` to draw the link-preview images. The site itself loads its fonts through `next/font/google` in `app/layout.tsx`.

| File | Family | Licence |
|------|--------|---------|
| `SpaceGrotesk-Bold-latin.ttf`, `SpaceGrotesk-Bold-latin-ext.ttf` | Space Grotesk 700, Latin and Latin Extended subsets | SIL Open Font License 1.1, © The Space Grotesk Project Authors |
| `SpaceGrotesk-Bold-vietnamese.ttf` | Space Grotesk 700, Vietnamese subset (with Basic Latin) | SIL Open Font License 1.1, © The Space Grotesk Project Authors |
| `Inter-Medium-latin.ttf`, `Inter-Medium-latin-ext.ttf` | Inter 500, Latin and Latin Extended subsets | SIL Open Font License 1.1, © The Inter Project Authors |

The Latin and Latin Extended files are the subsets published by Fontsource (`@fontsource/space-grotesk` 5.3.1, `@fontsource/inter` 5.3.2). The Vietnamese file is the one the Google Fonts API serves for `https://fonts.googleapis.com/css?family=Space+Grotesk:700&subset=vietnamese` to a client that takes TrueType: `https://fonts.gstatic.com/s/spacegrotesk/v22/V8mQoQDjQSkFtoMM3T6r8E7mF71Q-gOoraIAEj4PVnsrPMVBTyJL.ttf`, downloaded 2026-12-30, unchanged (SHA-256 `f2b9ab4e0fc75c8a067344d64bc3e4b0dda70ea0e5f614477e020ca7f5152bff`; weight class 700, static, 333 characters). Licence text: https://openfontlicense.org

Each Space Grotesk file is registered under its own family name (`Space Grotesk`, `Space Grotesk Latin Ext`, `Space Grotesk Vietnamese`), and the tag cards list all three in that order. `next/og` draws a family from one file per weight, so a second file under the same name is never used: before 2026-12-30 the Latin Extended file was registered as `Space Grotesk` and letters such as ń fell back to a thinner face. The two Inter files still share the name `Inter`; the cards' Inter text is ASCII.

`next/og` fetches glyphs these files lack (Japanese, Chinese) from Google Fonts when it draws a card, in a lighter weight. The tag cards measure the tag from the Space Grotesk files themselves (`readAdvances` in `lib/tag-card-layout.ts`), so nothing needs re-measuring when a file changes.

Known limits of `next/og` (16.4) with tags in other scripts, checked 2026-12-30:

- Right-to-left scripts (Hebrew, Arabic, Syriac, Thaana, N'Ko and others): no bidi, so a name is drawn left to right in stored order and its letters read reversed; Arabic fails to draw at all (the fetched Arabic font has a GSUB lookup next/og cannot read, `lookupType: 5 - substFormat: 3`). So a tag whose name has any strong right-to-left character gets the site card instead, at the route's size (`hasStrongRtl` in `lib/tag-card-layout.ts`, checked before drawing; owner decision 2026-12-30). It is cached for a day when the tag lookup answered, for a minute when the name came from the URL during an outage.
- Any other card that fails to draw is replaced by the site card, cached for a minute.
- Keycaps (1️⃣): the emoji image is fetched, but drawn only when the keycap starts the text. After other characters (always on the tag's first line, which starts with `#`) it is drawn as the digit and two missing-glyph boxes. Measured as that wider form.
- Characters with no glyph anywhere draw as a box; the tag area is clipped, so nothing wider than measured paints over the tagline.
