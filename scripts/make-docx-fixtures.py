#!/usr/bin/env python3
"""Regenerate the Word to PDF fixture in e2e/fixtures/ (standard library only).

    python3 scripts/make-docx-fixtures.py

Output:
  - report.docx, 3 pages:
    1. heading "Annual report", a paragraph with bold text, a web link and a footnote, a numbered list
       (two items), a table with a shaded header row, a paragraph in the unavailable font
       "Comic Sans MS", a tracked change ("old" replaced by "new"), a red picture and a broken one,
       a link to the bookmark on page 3
    2. after a page break, heading "Details"
    3. a landscape section, heading "Appendix"
    Header "Mantis Ltd", footer "Page X of Y".
"""
import struct
import zipfile
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "e2e" / "fixtures" / "report.docx"
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS = (
    f'xmlns:w="{W}" xmlns:r="{R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
)
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'


def run(text, props=""):
    return f'<w:r><w:rPr>{props}</w:rPr><w:t xml:space="preserve">{text}</w:t></w:r>'


def para(content, props=""):
    return f"<w:p><w:pPr>{props}</w:pPr>{content}</w:p>"


def field(code):
    return f'<w:fldSimple w:instr=" {code} "><w:r><w:t>9</w:t></w:r></w:fldSimple>'


def picture(rel):
    return (
        '<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><wp:docPr id="1" name="p"/><a:graphic>'
        '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p"/><pic:cNvPicPr/></pic:nvPicPr>'
        f'<pic:blipFill><a:blip r:embed="{rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/>'
        '<a:ext cx="914400" cy="457200"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    )


def section(width, height, extra=""):
    return (
        f'<w:sectPr><w:headerReference w:type="default" r:id="head"/><w:footerReference w:type="default" r:id="foot"/>'
        f'<w:pgSz w:w="{width}" w:h="{height}"{extra}/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'
    )


def row(cells, shade=""):
    fill = f'<w:shd w:val="clear" w:color="auto" w:fill="{shade}"/>' if shade else ""
    return "<w:tr>" + "".join(f'<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>{fill}</w:tcPr>{para(run(c))}</w:tc>' for c in cells) + "</w:tr>"


BORDERS = "".join(f'<w:{s} w:val="single" w:sz="4" w:space="0" w:color="auto"/>' for s in ("top", "left", "bottom", "right", "insideH", "insideV"))
H1 = '<w:pStyle w:val="Heading1"/>'
ITEM = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
body = "".join(
    [
        para(run("Annual report"), H1),
        para(
            run("The year was ")
            + run("very good", "<w:b/>")
            + run(", as ")
            + f'<w:hyperlink r:id="web">{run("example.com")}</w:hyperlink>'
            + run(" explains.")
            + '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>'
        ),
        para(run("Sales grew"), ITEM),
        para(run("Costs fell"), ITEM),
        f'<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblBorders>{BORDERS}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>'
        + row(["Region", "Units"], "D9D9D9")
        + row(["North", "55"])
        + "</w:tbl>",
        para(run("Written by hand", '<w:rFonts w:ascii="Comic Sans MS" w:hAnsi="Comic Sans MS"/>')),
        para(
            run("A ")
            + '<w:del w:id="1" w:author="a"><w:r><w:delText>old</w:delText></w:r></w:del>'
            + f'<w:ins w:id="2" w:author="a">{run("new")}</w:ins>'
            + run(" word")
        ),
        para(picture("red") + picture("broken")),
        para(f'<w:hyperlink w:anchor="end">{run("Go to the appendix")}</w:hyperlink>'),
        para('<w:r><w:br w:type="page"/></w:r>'),
        para(run("Details"), H1),
        para(run("The second page."), section(12240, 15840)),
        para(f'<w:bookmarkStart w:id="7" w:name="end"/>{run("Appendix")}<w:bookmarkEnd w:id="7"/>', H1),
        section(15840, 12240, ' w:orient="landscape"'),
    ]
)


def rels(*items):
    lines = "".join(f'<Relationship Id="{i}" Type="{R}/{kind}" Target="{target}"{" TargetMode=" + chr(34) + "External" + chr(34) if external else ""}/>' for i, kind, target, external in items)
    return f'{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{lines}</Relationships>'


def png(width, height, rgb):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = (b"\0" + bytes(rgb) * width) * height
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


KIND = "application/vnd.openxmlformats-officedocument.wordprocessingml"
PARTS = {
    "[Content_Types].xml": f'{HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="emf" ContentType="image/x-emf"/>'
    f'<Override PartName="/word/document.xml" ContentType="{KIND}.document.main+xml"/>'
    + "".join(f'<Override PartName="/word/{n}.xml" ContentType="{KIND}.{t}+xml"/>' for n, t in (("styles", "styles"), ("numbering", "numbering"), ("footnotes", "footnotes"), ("header1", "header"), ("footer1", "footer")))
    + "</Types>",
    "_rels/.rels": rels(("r1", "officeDocument", "word/document.xml", False)),
    "word/document.xml": f"{HEAD}<w:document {NS}><w:body>{body}</w:body></w:document>",
    "word/_rels/document.xml.rels": rels(
        ("styles", "styles", "styles.xml", False),
        ("numbering", "numbering", "numbering.xml", False),
        ("footnotes", "footnotes", "footnotes.xml", False),
        ("head", "header", "header1.xml", False),
        ("foot", "footer", "footer1.xml", False),
        ("web", "hyperlink", "https://example.com/report", True),
        ("red", "image", "media/red.png", False),
        ("broken", "image", "media/broken.emf", False),
    ),
    "word/styles.xml": f'{HEAD}<w:styles {NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>'
    '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>',
    "word/numbering.xml": f'{HEAD}<w:numbering {NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>'
    '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
    "word/footnotes.xml": f'{HEAD}<w:footnotes {NS}><w:footnote w:id="1">{para("<w:r><w:rPr><w:vertAlign w:val=" + chr(34) + "superscript" + chr(34) + "/></w:rPr><w:footnoteRef/></w:r>" + run(" Before tax."))}</w:footnote></w:footnotes>',
    "word/header1.xml": f'{HEAD}<w:hdr {NS}>{para(run("Mantis Ltd"))}</w:hdr>',
    "word/footer1.xml": f'{HEAD}<w:ftr {NS}>{para(run("Page ") + field("PAGE") + run(" of ") + field("NUMPAGES"))}</w:ftr>',
    "word/media/red.png": png(40, 20, (200, 30, 30)),
    "word/media/broken.emf": b"not a drawing",
}

with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
    for name, data in PARTS.items():
        # A fixed date keeps the file the same from one run to the next.
        z.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), data, zipfile.ZIP_DEFLATED)
