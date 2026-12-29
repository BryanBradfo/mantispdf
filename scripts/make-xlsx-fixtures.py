#!/usr/bin/env python3
"""Regenerate the Excel to PDF fixture in e2e/fixtures/ (standard library only).

    python3 scripts/make-xlsx-fixtures.py

Output:
  - budget.xlsx, 4 pages when wide sheets are fitted to the page (more at the actual size):
    1. "Budget": a merged title in the unavailable font "Comic Sans MS", a shaded header row, dates,
       euros, percentages, a rule that turns numbers over 1000 red, a link to the web and one to
       "Months", a formula without a saved result, a number too wide for its column, a red picture and
       a broken one
    2. "Months": 24 columns, one page wide once fitted, 60 rows on 2 pages whose first row is
       repeated, header "budget.xlsx", footer "Page X of Y"
    3. "Secret": hidden
    4. "Chart": a column chart on a sheet of its own
"""
import struct
import zipfile
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "e2e" / "fixtures" / "budget.xlsx"
S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
XDR = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'


def png(rgb):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress((b"\0" + bytes(rgb) * 2) * 2))
        + chunk(b"IEND", b"")
    )


def rels(*items):
    body = "".join(
        f'<Relationship Id="{i}" Type="{R}/{t}" Target="{to}"{" TargetMode=" + chr(34) + "External" + chr(34) if to.startswith("http") else ""}/>'
        for i, t, to in items
    )
    return f'{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{body}</Relationships>'


def text(ref, value, style=0):
    return f'<c r="{ref}" s="{style}" t="inlineStr"><is><t>{value}</t></is></c>'


def number(ref, value, style=0):
    return f'<c r="{ref}" s="{style}"><v>{value}</v></c>'


def row(n, cells):
    return f'<row r="{n}">{"".join(cells)}</row>'


def name(c):
    return (chr(64 + (c - 1) // 26) if c > 26 else "") + chr(65 + (c - 1) % 26)


def picture(col, rel):
    return (
        f"<xdr:oneCellAnchor><xdr:from><xdr:col>{col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>9</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>"
        f'<xdr:ext cx="914400" cy="457200"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="p"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="{rel}"/>'
        '<a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom prst="rect"/></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>'
    )


budget = "".join([
    row(1, [text("A1", "Budget 2026", 1)]),
    row(2, [text(f"{c}2", v, 2) for c, v in zip("ABCD", ["Date", "Item", "Amount", "Share"])]),
    row(3, [number("A3", 46037, 3), text("B3", "Rent"), number("C3", 1250.5, 4), number("D3", 0.625, 5)]),
    row(4, [number("A4", 46068, 3), text("B4", "Food"), number("C4", 750, 4), number("D4", 0.375, 5)]),
    row(5, [text("B5", "Total"), '<c r="C5" s="4"><f>SUM(C3:C4)</f></c>']),
    row(6, [text("A6", "Our site")]),
    row(7, [text("A7", "See the months")]),
    row(8, [number("E8", 123456789.25, 4)]),
])
months = row(1, [text(f"{name(c)}1", f"Month {c}", 2) for c in range(1, 25)]) + "".join(
    row(r, [number(f"{name(c)}{r}", r * c) for c in range(1, 25)]) for r in range(2, 61)
)
styles = f"""{HEAD}<styleSheet xmlns="{S}"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="16"/><name val="Comic Sans MS"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border></borders>
<cellXfs count="6"><xf/><xf fontId="1"><alignment horizontal="center"/></xf><xf fontId="2" fillId="2" borderId="1"/><xf numFmtId="14" borderId="1"/><xf numFmtId="164" borderId="1"/><xf numFmtId="9" borderId="1"/></cellXfs>
<dxfs count="1"><dxf><font><color rgb="FFC00000"/></font></dxf></dxfs></styleSheet>"""
points = "".join(f'<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>' for i, v in enumerate([3, 5, 4]))
names = "".join(f'<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>' for i, v in enumerate(["Spring", "Summer", "Autumn"]))
chart = f"""{HEAD}<c:chartSpace xmlns:c="{C}" xmlns:a="{A}"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
<c:ser><c:idx val="0"/><c:order val="0"/><c:cat><c:strRef><c:f>x</c:f><c:strCache><c:ptCount val="3"/>{names}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>x</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/>{points}</c:numCache></c:numRef></c:val></c:ser>
<c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>"""
frame = f"""{HEAD}<xdr:wsDr xmlns:xdr="{XDR}" xmlns:a="{A}" xmlns:r="{R}"><xdr:absoluteAnchor><xdr:pos x="0" y="0"/><xdr:ext cx="0" cy="0"/><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="c"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="{C}"><c:chart xmlns:c="{C}" r:id="c"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:absoluteAnchor></xdr:wsDr>"""

PARTS = {
    "[Content_Types].xml": f'{HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
    + "".join(
        f'<Override PartName="/xl/{p}" ContentType="application/vnd.openxmlformats-officedocument.{t}+xml"/>'
        for p, t in [
            ("workbook.xml", "spreadsheetml.sheet.main"), ("styles.xml", "spreadsheetml.styles"),
            *[(f"worksheets/sheet{i}.xml", "spreadsheetml.worksheet") for i in (1, 2, 3)],
            ("chartsheets/sheet1.xml", "spreadsheetml.chartsheet"), ("drawings/drawing1.xml", "drawing"), ("drawings/drawing2.xml", "drawing"), ("charts/chart1.xml", "drawingml.chart"),
        ]
    )
    + "</Types>",
    "_rels/.rels": rels(("w", "officeDocument", "xl/workbook.xml")),
    "xl/workbook.xml": f'{HEAD}<workbook xmlns="{S}" xmlns:r="{R}"><sheets><sheet name="Budget" sheetId="1" r:id="s1"/><sheet name="Months" sheetId="2" r:id="s2"/>'
    '<sheet name="Secret" sheetId="3" state="hidden" r:id="s3"/><sheet name="Chart" sheetId="4" r:id="s4"/></sheets>'
    '<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="1">Months!$1:$1</definedName></definedNames></workbook>',
    "xl/_rels/workbook.xml.rels": rels(*[(f"s{i}", "worksheet", f"worksheets/sheet{i}.xml") for i in (1, 2, 3)], ("s4", "chartsheet", "chartsheets/sheet1.xml"), ("st", "styles", "styles.xml")),
    "xl/styles.xml": styles,
    "xl/worksheets/sheet1.xml": f'{HEAD}<worksheet xmlns="{S}" xmlns:r="{R}"><cols><col min="1" max="4" width="14" customWidth="1"/><col min="5" max="5" width="6" customWidth="1"/></cols><sheetData>{budget}</sheetData>'
    '<mergeCells count="1"><mergeCell ref="A1:D1"/></mergeCells><conditionalFormatting sqref="C3:C4"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>1000</formula></cfRule></conditionalFormatting>'
    '<hyperlinks><hyperlink ref="A6" r:id="web"/><hyperlink ref="A7" location="Months!A60"/></hyperlinks><pageSetup paperSize="9" orientation="portrait"/><drawing r:id="d"/></worksheet>',
    "xl/worksheets/_rels/sheet1.xml.rels": rels(("web", "hyperlink", "https://example.com/budget"), ("d", "drawing", "../drawings/drawing1.xml")),
    "xl/worksheets/sheet2.xml": f'{HEAD}<worksheet xmlns="{S}"><cols><col min="1" max="24" width="10" customWidth="1"/></cols><sheetData>{months}</sheetData><pageSetup paperSize="9"/>'
    "<headerFooter><oddHeader>&amp;C&amp;F</oddHeader><oddFooter>&amp;RPage &amp;P of &amp;N</oddFooter></headerFooter></worksheet>",
    "xl/worksheets/sheet3.xml": f'{HEAD}<worksheet xmlns="{S}"><sheetData>{row(1, [text("A1", "Not for you")])}</sheetData></worksheet>',
    "xl/chartsheets/sheet1.xml": f'{HEAD}<chartsheet xmlns="{S}" xmlns:r="{R}"><pageSetup paperSize="9"/><drawing r:id="d"/></chartsheet>',
    "xl/chartsheets/_rels/sheet1.xml.rels": rels(("d", "drawing", "../drawings/drawing2.xml")),
    "xl/drawings/drawing1.xml": f'{HEAD}<xdr:wsDr xmlns:xdr="{XDR}" xmlns:a="{A}" xmlns:r="{R}">{picture(0, "red")}{picture(2, "bad")}</xdr:wsDr>',
    "xl/drawings/_rels/drawing1.xml.rels": rels(("red", "image", "../media/red.png"), ("bad", "image", "../media/bad.png")),
    "xl/drawings/drawing2.xml": frame,
    "xl/drawings/_rels/drawing2.xml.rels": rels(("c", "chart", "../charts/chart1.xml")),
    "xl/charts/chart1.xml": chart,
    "xl/media/red.png": png((200, 30, 30)),
    "xl/media/bad.png": b"not a picture",
}

with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
    for path, content in PARTS.items():
        z.writestr(zipfile.ZipInfo(path, (2026, 1, 1, 0, 0, 0)), content, zipfile.ZIP_DEFLATED)
print(OUT)
