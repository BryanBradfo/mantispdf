"""Generate e2e/fixtures/blanks.pdf: 11 Letter pages for the Remove Blank Pages tests.

1 text, 2 empty, 3 blank scan (noise, uneven light, dust, edge shadow), 4 page number only,
5 a picture that cannot be decoded, 6 invisible text, 7 blank scan with show-through, 8 text,
9 a picture mask that cannot be decoded, 10 drawing in a hidden layer, 11 pale gradient of bars.

    python3 scripts/make-blank-fixture.py
"""
import io
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

random.seed(4)
W, H = 850, 1100


def scan(back: bool) -> bytes:
    img = Image.new("L", (W, H))
    img.putdata([int(240 - 25 * x / W + random.gauss(0, 2.5)) for _ in range(H) for x in range(W)])
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, 9, H], fill=90)
    for _ in range(12):
        x, y = random.randrange(40, W - 40), random.randrange(40, H - 40)
        draw.rectangle([x, y, x + 1, y + 1], fill=60)
    if back:
        for line in range(30):
            for word in range(9):
                x = 100 + word * 72
                draw.rectangle([x, 120 + line * 28, x + 55, 130 + line * 28], fill=196)
        img = img.filter(ImageFilter.GaussianBlur(1))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=70)
    return out.getvalue()


def text(s: str, y: int = 700, size: int = 24, mode: int = 0) -> bytes:
    return b"BT /F1 %d Tf %d Tr 72 %d Td (%s) Tj ET" % (size, mode, y, s.encode())


LOREM = b"\n".join(text("The quick brown fox jumps over the lazy dog, again and again.", 700 - i * 18, 12) for i in range(20))
DRAW = b"q 612 0 0 792 0 0 cm /Im Do Q"
pages: list[tuple[bytes, bytes | None]] = [
    (text("First page", 740) + b"\n" + LOREM, None),
    (b"", None),
    (DRAW, scan(False)),
    (text("4", 40, 10), None),
    (DRAW, b"\xff\xd8\xff\xe0\x00\x04\x00\x00\xff\xd9"),
    (text("Hidden words", mode=3), None),
    (DRAW, scan(True)),
    (text("Last page", 740) + b"\n" + LOREM, None),
    (b"MASK", None),
    (b"/OC /Layer BDC " + b" ".join(b"72 %d 400 6 re f" % (100 + i * 20) for i in range(25)) + b" EMC", None),
    (b"\n".join(b"%.3f g 0 %d 612 14 re f" % (1 - i * 0.0028, i * 14) for i in range(12)), None),
]

objs: list[bytes] = [
    b"<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [4 0 R] /D << /OFF [4 0 R] >> >> >>",
    b"",
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    b"<< /Type /OCG /Name (Hidden) >>",
]


def add(body: bytes) -> int:
    objs.append(body)
    return len(objs)


kids = []
for content, image in pages:
    res = b"/Font << /F1 3 0 R >> /Properties << /Layer 4 0 R >>"
    if content == b"MASK":
        content = b"612 0 0 792 0 0 cm /Im Do"
        bad = b"not a picture at all"
        n = add(
            b"<< /Type /XObject /Subtype /Image /ImageMask true /Width 1700 /Height 2200 /BitsPerComponent 1"
            b" /Filter /JBIG2Decode /Length %d >>\nstream\n" % len(bad) + bad + b"\nendstream"
        )
        res += b" /XObject << /Im %d 0 R >>" % n
    if image is not None:
        n = add(
            b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8"
            b" /Filter /DCTDecode /Length %d >>\nstream\n" % (W, H, len(image)) + image + b"\nendstream"
        )
        res += b" /XObject << /Im %d 0 R >>" % n
    c = add(b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream")
    kids.append(add(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents %d 0 R /Resources << %s >> >>" % (c, res)))
objs[1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (b" ".join(b"%d 0 R" % k for k in kids), len(kids))

out = bytearray(b"%PDF-1.4\n")
offsets = []
for i, body in enumerate(objs, 1):
    offsets.append(len(out))
    out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
xref = len(out)
out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
for o in offsets:
    out += b"%010d 00000 n \n" % o
out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)

OUT = Path(__file__).resolve().parent.parent / "e2e" / "fixtures" / "blanks.pdf"
OUT.write_bytes(bytes(out))
print(f"wrote {OUT} ({len(out)} bytes)")
