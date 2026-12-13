# Brand assets

| File | What |
| --- | --- |
| `chatfield-logo.svg` | The team logo, as served at https://chatfieldrobotics.org/logo.svg. Source of every icon below. |
| `icon.svg` | The scouting app mark: the logo in white on flat team red, framed by camera-viewfinder corners. |

Team colors (from chatfieldrobotics.org): red `#B5121B`, dark red `#6E0B12`,
silver `#BFC3C7`, black `#080808`.

Style rules for both apps:

- Flat colors only, no gradients (the mark, cards, tiles and loading states).
- The name is set on one line: **RESONANCE** in white, **SCOUTING** in muted
  grey, Barlow Condensed Bold, next to the mark. The team number goes elsewhere
  (sidebar status, top bar tag), not under the name.
- Red is for the primary action and the brand rule; numbers and data stay
  neutral.

`tools/make-icons.py` regenerates the mark everywhere it's used:

```sh
python3 assets/tools/make-icons.py assets/chatfield-logo.svg . /tmp/icons
```

It writes `assets/icon.svg`, `web/public/favicon.svg`, and the Android
launcher/in-app vector drawables (`ic_launcher_background`,
`ic_launcher_foreground`, `ic_launcher_monochrome`, `scouting_logo`), plus
`square.svg`, `round.svg` and `legacy.svg` in the output folder. Render those
three to PNG (any SVG renderer, e.g. resvg) for `web/public/apple-touch-icon.png`
(180 px, from `square.svg`) and the pre-Android-8 launcher icons in
`android/app/src/main/res/mipmap-*/` (48/72/96/144/192 px, `legacy.svg` →
`ic_launcher.png`, `round.svg` → `ic_launcher_round.png`).
