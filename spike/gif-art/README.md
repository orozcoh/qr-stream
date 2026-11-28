# GIF modules spike

Throwaway playground for colouring QR modules from an animated GIF. **Not a library
API.** Packets, versions, fps and pacing are the real ones; only the paint differs,
so the deployed receiver decodes it with no changes.

## Run

```bash
pnpm dev
# open http://localhost:5173/spike/gif-art/
```

Pick a JSON payload (or hit **Use sample JSON**), pick a GIF, and Start. With no GIF
the page builds a synthetic plasma animation, so it renders immediately.

## Modes

| # | Name | What it does |
|---|------|--------------|
| 1 | Mosaic | One GIF frame per packet, sampled spatially into the modules. |
| 2 | Smooth | The matrix holds; the GIF plays at its own frame durations. |
| 3 | Palette | Four dominant colours per GIF frame tint the grid as a gradient. |

Toggles: squares vs dots (finder patterns stay solid), frame hold (art only), dark-module
luminance clamp (10–70%), duotone light modules (squares only), and black finder/timing
patterns. Clamping keeps every dark module below the threshold a camera binarizer needs;
hue survives, brightness does not. Above ~40% the page marks the clamp as risky: contrast against white drops and a
camera receiver may start dropping frames.

Frame hold repeats each packet for N intervals (default 2). The matrix stops moving while
the GIF keeps animating, which makes the image much steadier. Duplicates are ignored by the
receiver, so it is safe, but transfer time scales by N. Hold exists only on this art page;
normal qr-stream pacing is untouched.

## Test

Run this page on a laptop, open <https://qr-stream.digitalerror.xyz> on a phone,
Receive, and point the camera. Use no passphrase for the first run. The wire format
is `1.0.0-rc.1` / `0.2.0` plaintext-compatible.

Useful measurements while comparing modes:

- Does the GIF read as itself at `fast` (97×97 modules)?
- Does the receiver progress at roughly the normal rate, or do frames get dropped?
- Is smooth (2) or the packet-paced mosaic (1) the better look?

## Limits

- GIF frames are capped at 360 and downscaled to one pixel per module.
- `ImageDecoder` ships in Chrome/Edge and Safari 17.4+; elsewhere the page falls back
  to the synthetic animation.
- The quiet zone and light modules stay white unless duotone is on; art never enters
  the quiet zone.
- The GIF cannot influence which modules are dark. That would corrupt packets.
