# QuickRead

Hold-to-read speed reader (RSVP): words flash one at a time at a fixed point, with a red
"optimal recognition point" letter so your eyes never move.

## Run

No build step. Serve the folder and open it:

```sh
python3 serve.py
```

- Desktop: http://localhost:5173 (hold Space to read, ↑/↓ speed, ←/→ sentence back/forward)
- iPhone on the same Wi-Fi: http://<your-mac-LAN-IP>:5173, then Share → Add to Home Screen
  for fullscreen. Turn the phone sideways.

## Controls

- **Hold** anywhere (still, ~0.17 s): reading starts, warming up from 55% to full speed over 1.4 s
- **Slide up/down while holding**: faster/slower (100 px ≈ 200 wpm). Labelled comfortable / some loss / skimming
- **Swipe left while holding**: back one sentence
- **Let go**: the page fades back in, with your last word highlighted
- **Tap a word**: start there. ☰ is the contents, Aa is settings (theme, font, size, context line, recall check, rest reminders)
- Desktop: hold Space; ↑/↓ speed; ←/→ sentence; C contents

The recall check, refreshers, pacing and speed zones come from the research in [RESEARCH.md](RESEARCH.md).

## Files

- `js/parse.js`: EPUB (JSZip), text-layer PDF (pdf.js), TXT and HTML → paragraphs. Scanned PDFs are detected and rejected (OCR not built yet)
- `js/app.js`: timing, pivot letter, gestures, paused context view
- `js/store.js`: IndexedDB library and reading position (stays on the device)

Tuning constants are at the top of `js/app.js`.
