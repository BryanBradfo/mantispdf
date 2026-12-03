#!/usr/bin/env python3
"""Regenerate the PDF to Word fixtures in e2e/fixtures/ (needs python-docx, Pillow and LibreOffice).

    python3 scripts/make-word-fixtures.py

Each document is written with python-docx, then printed to PDF by LibreOffice (`soffice --headless`):
  - word-report.pdf, 2 pages (A4): a title, Heading 1 and 2 sections, a paragraph with a web link
    (https://example.com/report), a numbered and a bulleted list, a ruled 3 x 4 table with a bold
    header row, a bar chart picture, a page-number footer
  - word-invoice.pdf, 1 page (A4): a logo picture, a right-aligned title and address block, a ruled
    table with a shaded header row and right-aligned amounts, totals, a small grey note
"""
import shutil
import subprocess
import tempfile
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "e2e" / "fixtures"


def chart(path: Path) -> None:
    im = Image.new("RGB", (320, 160), "white")
    d = ImageDraw.Draw(im)
    d.line([20, 150, 310, 150], fill="black", width=2)
    d.line([20, 10, 20, 150], fill="black", width=2)
    for i, v in enumerate([50, 90, 70, 120, 135]):
        x = 35 + i * 55
        d.rectangle([x, 150 - v, x + 35, 150], fill=(60 + i * 35, 110, 200 - i * 25))
    im.save(path)


def logo(path: Path) -> None:
    im = Image.new("RGB", (180, 60), "white")
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, 59, 59], fill=(20, 60, 140))
    d.ellipse([10, 10, 50, 50], fill=(240, 180, 30))
    im.save(path)


def page_number_footer(section) -> None:
    p = section.footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.add_run("Page ")
    run = p.add_run()
    for kind, text in (("begin", None), (None, "PAGE"), ("end", None)):
        if kind:
            el = OxmlElement("w:fldChar")
            el.set(qn("w:fldCharType"), kind)
        else:
            el = OxmlElement("w:instrText")
            el.set(qn("xml:space"), "preserve")
            el.text = text
        run._r.append(el)


def hyperlink(paragraph, url: str, text: str) -> None:
    r_id = paragraph.part.relate_to(url, RELATIONSHIP_TYPE.HYPERLINK, is_external=True)
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), r_id)
    run = OxmlElement("w:r")
    props = OxmlElement("w:rPr")
    color = OxmlElement("w:color")
    color.set(qn("w:val"), "0563C1")
    underline = OxmlElement("w:u")
    underline.set(qn("w:val"), "single")
    props.append(color)
    props.append(underline)
    run.append(props)
    t = OxmlElement("w:t")
    t.text = text
    run.append(t)
    link.append(run)
    paragraph._p.append(link)


def shade(cell, fill: str) -> None:
    sh = OxmlElement("w:shd")
    sh.set(qn("w:val"), "clear")
    sh.set(qn("w:fill"), fill)
    cell._tc.get_or_add_tcPr().append(sh)


def a4(d: Document) -> None:
    s = d.sections[0]
    s.page_width, s.page_height = Cm(21), Cm(29.7)
    s.left_margin = s.right_margin = Cm(2.5)


BODY = (
    "The committee reviewed the results of each regional site and compared them with the targets agreed "
    "at the start of the year. Most sites met their objectives, and the two that did not have a plan for "
    "the next quarter. "
)


def report(tmp: Path) -> Path:
    chart(tmp / "chart.png")
    d = Document()
    a4(d)
    page_number_footer(d.sections[0])
    d.add_heading("Quarterly Report", 0)
    d.add_heading("Summary", 1)
    d.add_paragraph(BODY * 2)
    p = d.add_paragraph("The full figures are published at ")
    hyperlink(p, "https://example.com/report", "example.com/report")
    p.add_run(" for every reader.")
    d.add_heading("Decisions", 2)
    for t in ["Open a second warehouse in the spring.", "Replace the old ordering system.", "Audit every site twice a year."]:
        d.add_paragraph(t, style="List Number")
    d.add_paragraph("Risks to watch:")
    for t in ["Carrier prices", "Staffing in the summer"]:
        d.add_paragraph(t, style="List Bullet")
    d.add_heading("Results by region", 1)
    rows = [("Region", "Revenue", "Orders", "On time"), ("North", "12,450", "48,210", "96 %"), ("South", "15,120", "61,577", "97 %")]
    t = d.add_table(rows=len(rows), cols=4)
    t.style = "Table Grid"
    for i, row in enumerate(rows):
        for j, v in enumerate(row):
            t.cell(i, j).text = v
            if i == 0:
                t.cell(i, j).paragraphs[0].runs[0].bold = True
    d.add_paragraph()
    d.add_picture(str(tmp / "chart.png"), width=Cm(8))
    d.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    d.add_paragraph("Figure 1. Orders by month.").runs[0].italic = True
    d.add_page_break()
    d.add_heading("Outlook", 1)
    d.add_paragraph(BODY)
    path = tmp / "word-report.docx"
    d.save(path)
    return path


def invoice(tmp: Path) -> Path:
    logo(tmp / "logo.png")
    d = Document()
    a4(d)
    d.add_picture(str(tmp / "logo.png"), width=Cm(4))
    p = d.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    r = p.add_run("INVOICE")
    r.bold = True
    r.font.size = Pt(22)
    p = d.add_paragraph("Invoice no. 2026-0142\nDate: 3 December 2026")
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    d.add_paragraph().add_run("Bill to").bold = True
    d.add_paragraph("Globex Corporation\n12 Industrial Avenue\n69002 Lyon, France")
    rows = [("Description", "Qty", "Unit price", "Amount"), ("Cordless drill", "4", "129.00", "516.00"), ("Safety goggles", "25", "6.90", "172.50")]
    t = d.add_table(rows=len(rows), cols=4)
    t.style = "Table Grid"
    for i, row in enumerate(rows):
        for j, v in enumerate(row):
            c = t.cell(i, j)
            c.text = v
            if i == 0:
                c.paragraphs[0].runs[0].bold = True
                shade(c, "D9E2F3")
            if j > 0:
                c.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
    d.add_paragraph()
    p = d.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    p.add_run("Total due: 688.50 EUR").bold = True
    p = d.add_paragraph("Payment by bank transfer within thirty days.")
    p.runs[0].font.size = Pt(9)
    p.runs[0].font.color.rgb = RGBColor(0x55, 0x55, 0x55)
    path = tmp / "word-invoice.docx"
    d.save(path)
    return path


def main() -> None:
    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)
        for docx in (report(tmp), invoice(tmp)):
            subprocess.run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", str(tmp), str(docx)], check=True, capture_output=True)
            shutil.copy(tmp / f"{docx.stem}.pdf", OUT / f"{docx.stem}.pdf")
            print(OUT / f"{docx.stem}.pdf")


if __name__ == "__main__":
    main()
