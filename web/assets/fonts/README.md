# Fonts for generated images

Used only by `lib/og-card.tsx` to draw the link-preview images. The site itself loads its fonts through `next/font/google` in `app/layout.tsx`.

| File | Family | Licence |
|------|--------|---------|
| `SpaceGrotesk-Bold-latin.ttf`, `SpaceGrotesk-Bold-latin-ext.ttf` | Space Grotesk 700, Latin and Latin Extended subsets | SIL Open Font License 1.1, © The Space Grotesk Project Authors |
| `Inter-Medium-latin.ttf`, `Inter-Medium-latin-ext.ttf` | Inter 500, Latin and Latin Extended subsets | SIL Open Font License 1.1, © The Inter Project Authors |

The files are the subsets published by Fontsource (`@fontsource/space-grotesk` 5.3.1, `@fontsource/inter` 5.3.2). Licence text: https://openfontlicense.org

`next/og` fetches glyphs these files lack (Japanese, Chinese) from Google Fonts when it draws a card. The glyph widths in `lib/og-card.tsx` (`DISPLAY_ADVANCE_EM`) come from `SpaceGrotesk-Bold-latin.ttf`: re-measure them if that file changes.
