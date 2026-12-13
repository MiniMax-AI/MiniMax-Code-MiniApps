# Artwork

All images in this package were produced by the author. The facts below are the
ones that can be verified from the package itself; see `docs/asset-provenance.json`
for sizes, frame counts and SHA-256 hashes.

## What ships

| File | Format | Size | What it is |
| --- | --- | --- | --- |
| `icon.png` | PNG | 498 × 498 | Plugin icon (the bunny avatar) |
| `miniapp/client/assets/bunny-avatar.png` | PNG (RGBA) | 498 × 498 | Ball avatar |
| `miniapp/client/assets/bunny-avatar-96.png` | PNG (RGBA) | 96 × 96 | Ball avatar, downscaled |
| `miniapp/client/assets/mood-{idle,thinking,working,celebrate}.webp` | WebP, lossless animated with alpha | 96 × 96 | Four mood tracks (12 / 21 / 8 / 32 frames) |
| `miniapp/client/assets/mood-*.still.png` | PNG (RGBA) | 96 × 96 | First frame of each mood track, used while the ball is idle |
| `tests/proofs/mood-*.proof.png` | PNG (RGBA) | frames laid out horizontally | Decoded pixel proofs used by the asset checks |

No image in this package carries EXIF, XMP, ICC or text chunks, so none of them
contains machine or personal information.

## How the mood tracks were made

Each track was cut out of source material the author provided (animated stickers
and one video clip), then:

1. alpha comes from a character mask (mask model SAM3.1), with a 3 px geometric
   feather outside the hard core;
2. RGB is taken straight from the source frames, with de-fringe on edge pixels;
3. a circular alpha of radius 47 with a 1.2 px soft edge;
4. lossless animated WebP (`method=0`), frame count and frame durations unchanged.

The `celebrate` track additionally went through a readability bake that only
changes pixels (it does not change frame count or frame timing).

## Licence of the source material

The source repository records **no** licence, author or copyright field for any of
this material, and it records no provenance at all for `icon.png` and
`bunny-avatar*.png`. One of the source stickers carried third-party watermark
text, which was painted out during processing.

**The author confirms (2026-12-13) that all of this material — the four mood
tracks, `icon.png`, `bunny-avatar*.png`, the decoded proofs in `tests/proofs/`
and the prototype screenshots — may be redistributed with this package under the
package's MIT licence.** If that confirmation turns out to be wrong for a given
track, that track must be replaced with material that can be redistributed.
