#!/usr/bin/env python3
"""Regenerate the PowerPoint to PDF fixture in e2e/fixtures/ (needs python-pptx and pillow).

    python3 scripts/make-pptx-fixtures.py

Output:
  - slides.pptx, 4 slides, 16:9 (Calibri from the default theme):
    1. title "Quarterly review", a subtitle with a web link ("example.com")
    2. title "Sales", a column chart (North, South; Q1 to Q3) and a 3x3 table ("Total" row)
    3. HIDDEN, title "Backup numbers"
    4. title "Shapes", a gradient star, a rounded box in the unavailable font "Comic Sans MS" that jumps to
       slide 1, a half-transparent PNG, a picture whose bytes are a broken EMF
"""
import io
from pathlib import Path

from PIL import Image
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_SHAPE
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.opc.package import Part
from pptx.opc.packuri import PackURI
from pptx.util import Inches

OUT = Path(__file__).resolve().parent.parent / "e2e" / "fixtures" / "slides.pptx"

deck = Presentation()
deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)


def slide(layout, title):
    s = deck.slides.add_slide(deck.slide_layouts[layout])
    s.shapes.title.text = title
    return s


first = slide(0, "Quarterly review")
p = first.placeholders[1].text_frame.paragraphs[0]
p.add_run().text = "Read more on "
link = p.add_run()
link.text = "example.com"
link.hyperlink.address = "https://example.com/report"

sales = slide(5, "Sales")
data = CategoryChartData()
data.categories = ["Q1", "Q2", "Q3"]
data.add_series("North", (12, 19, 24))
data.add_series("South", (9, 14, 11))
sales.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(0.7), Inches(2), Inches(6), Inches(4.5), data)
table = sales.shapes.add_table(3, 3, Inches(7.2), Inches(2.4), Inches(5.4), Inches(1.6)).table
for r, row in enumerate([["Region", "Units", "Share"], ["North", "55", "62 %"], ["Total", "89", "100 %"]]):
    for c, text in enumerate(row):
        table.cell(r, c).text = text

slide(5, "Backup numbers")._element.set("show", "0")

shapes = slide(5, "Shapes")
star = shapes.shapes.add_shape(MSO_SHAPE.STAR_5_POINT, Inches(1), Inches(2.2), Inches(3), Inches(3))
star.fill.gradient()
box = shapes.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(5), Inches(2.5), Inches(3.5), Inches(1.5))
box.text_frame.text = "Back to the start"
box.text_frame.paragraphs[0].runs[0].font.name = "Comic Sans MS"
box.click_action.target_slide = first
png = io.BytesIO()
Image.new("RGBA", (40, 40), (200, 30, 30, 128)).save(png, "PNG")
shapes.shapes.add_picture(png, Inches(9.5), Inches(2.2), Inches(2), Inches(2))
broken = shapes.shapes.add_picture(png, Inches(9.5), Inches(4.8), Inches(2), Inches(1.5))
emf = Part(PackURI("/ppt/media/broken.emf"), "image/x-emf", deck.part.package, b"not a drawing")
broken._element.blipFill.find(".//{*}blip").set(
    "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed", shapes.part.relate_to(emf, RT.IMAGE)
)
deck.save(OUT)
