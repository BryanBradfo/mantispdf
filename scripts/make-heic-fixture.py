#!/usr/bin/env python3
"""Regenerate the HEIC e2e fixture e2e/fixtures/photo.heic (needs Pillow and pillow-heif).

    python3 -m venv /tmp/heicvenv && /tmp/heicvenv/bin/pip install pillow-heif
    /tmp/heicvenv/bin/python scripts/make-heic-fixture.py

Output: photo.heic, stored 64x32 px, left half red, right half blue, with an `irot` box (a quarter turn)
so it displays 32 wide x 64 tall with the red half on TOP and the blue half at the BOTTOM.
pillow-heif turns the EXIF orientation 6 given here into irot and resets the EXIF tag to 1, so the
upright result can only come from the decoder applying irot (no EXIF to fall back on). The script
checks that before writing.
"""
import io
from pathlib import Path

from PIL import Image
import pillow_heif

OUT = Path(__file__).resolve().parent.parent / "e2e" / "fixtures" / "photo.heic"


def make_heic() -> bytes:
    im = Image.new("RGB", (64, 32))
    im.paste((255, 0, 0), (0, 0, 32, 32))
    im.paste((0, 0, 255), (32, 0, 64, 32))
    exif = Image.Exif()
    exif[0x0112] = 6
    buf = io.BytesIO()
    pillow_heif.from_pillow(im).save(buf, quality=90, exif=exif.tobytes())
    return buf.getvalue()


def main() -> None:
    data = make_heic()
    assert data[4:12] == b"ftypheic", data[4:12]
    assert b"irot" in data, "pillow-heif did not write an irot box"
    shown = pillow_heif.open_heif(io.BytesIO(data))
    assert shown.size == (32, 64), shown.size
    pillow_heif.register_heif_opener()
    assert Image.open(io.BytesIO(data)).getexif().get(0x0112, 1) == 1, "EXIF orientation was kept"
    OUT.write_bytes(data)
    print(f"wrote {OUT} ({len(data)} bytes)")


if __name__ == "__main__":
    main()
