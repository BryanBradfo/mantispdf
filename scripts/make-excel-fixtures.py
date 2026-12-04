#!/usr/bin/env python3
"""Regenerate the PDF to Excel fixtures in e2e/fixtures/ (needs reportlab).

    python3 scripts/make-excel-fixtures.py

Output (deterministic, A4; Helvetica, and DejaVu Sans from /usr/share/fonts/truetype/dejavu for the statement):
  - excel-statement.pdf, 2 pages: a French bank statement WITHOUT any rule: an address block, an IBAN,
    a bold header row (Date, Libellé, Valeur, Débit, Crédit), dates dd/mm/yyyy, labels wrapped over a
    second line, right-aligned amounts with a narrow no-break space or a no-break space as thousands
    separator and a comma decimal ("1 234,56"), the header repeated on page 2, a totals row, a
    "Page n / 2" footer
  - excel-invoice.pdf, 1 page: an English invoice with a ruled grid table (bold shaded header, item
    codes "00123" and "AB-1042", quantities, "$1,234.50" prices, a "(25.00)" credit, a "-10% loyalty"
    text cell, a merged "Subtotal" cell over four columns, a "20%" tax rate)
  - excel-prices.pdf, 1 page: a borderless price list between two paragraphs (bold header, product
    names, right-aligned "1,250.00" prices, "5.5 %" VAT rates, ISO dates "2026-01-15")
"""
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Table, TableStyle

OUT = Path(__file__).resolve().parent.parent / "e2e" / "fixtures"
W, H = A4
NNBSP = "\u202f"
NBSP = "\u00a0"
FONTS = "/usr/share/fonts/truetype/dejavu"


def doc(name: str, title: str) -> canvas.Canvas:
    c = canvas.Canvas(str(OUT / name), pagesize=A4, invariant=1)
    c.setTitle(title)
    c.setAuthor("MantisPDF fixtures")
    return c


# ------------------------------------------------------------------------------------------------
# Bank statement (no rules at all)

STATEMENT = [
    # date, label (one or two lines), value date, debit, credit
    ("02/01/2026", ["SOLDE PRÉCÉDENT AU 31/12/2025"], "", "", f"2{NNBSP}450,18"),
    ("03/01/2026", ["CARTE 02/01 BOULANGERIE DU MARCHÉ", "PARIS 11E"], "03/01/2026", "8,40", ""),
    ("05/01/2026", ["PRLV SEPA EDF CLIENTS PARTICULIERS"], "05/01/2026", "74,00", ""),
    ("06/01/2026", ["VIR SEPA RECU DE SOCIETE DUPONT", "SALAIRE JANVIER 2026 REF 778812"], "06/01/2026", "", f"2{NBSP}312,45"),
    ("08/01/2026", ["CARTE 07/01 SUPERMARCHE CASINO"], "08/01/2026", "56,23", ""),
    ("10/01/2026", ["LOYER JANVIER"], "10/01/2026", f"1{NNBSP}050,00", ""),
    ("13/01/2026", ["CHEQUE N° 0001234"], "13/01/2026", "120,00", ""),
    ("14/01/2026", ["CARTE 13/01 SNCF VOYAGEURS", "BILLET PARIS LYON"], "14/01/2026", "89,90", ""),
    ("15/01/2026", ["PRLV SEPA ORANGE SA"], "15/01/2026", "39,99", ""),
    ("16/01/2026", ["VIR SEPA RECU REMBOURSEMENT CPAM"], "16/01/2026", "", "23,50"),
    ("19/01/2026", ["CARTE 18/01 PHARMACIE CENTRALE"], "19/01/2026", "12,80", ""),
    ("20/01/2026", ["RETRAIT DAB 20/01 PARIS BASTILLE"], "20/01/2026", "60,00", ""),
    ("21/01/2026", ["CARTE 20/01 LIBRAIRIE DES ÉCOLES"], "21/01/2026", "27,30", ""),
    ("22/01/2026", ["PRLV SEPA ASSURANCE HABITATION", "CONTRAT 55-889-120"], "22/01/2026", "18,75", ""),
    ("23/01/2026", ["COTISATION CARTE VISA PREMIER"], "23/01/2026", "11,25", ""),
    ("26/01/2026", ["CARTE 24/01 RESTAURANT LE PETIT ZINC"], "26/01/2026", "64,00", ""),
    ("27/01/2026", ["VIR SEPA EMIS VERS LIVRET A"], "27/01/2026", "300,00", ""),
    ("28/01/2026", ["CARTE 27/01 STATION TOTAL ENERGIES"], "28/01/2026", "71,42", ""),
    ("29/01/2026", ["PRLV SEPA FREE MOBILE"], "29/01/2026", "15,99", ""),
    ("30/01/2026", ["INTERETS CREDITEURS"], "31/01/2026", "", "1,12"),
    # Page 2
    ("02/02/2026", ["CARTE 31/01 CINEMA GAUMONT"], "02/02/2026", "23,80", ""),
    ("03/02/2026", ["VIR SEPA RECU DE M. MARTIN PIERRE", "PARTAGE VACANCES"], "03/02/2026", "", "450,00"),
    ("04/02/2026", ["CARTE 03/02 AMAZON EU SARL"], "04/02/2026", "129,99", ""),
    ("05/02/2026", ["PRLV SEPA EDF CLIENTS PARTICULIERS"], "05/02/2026", "74,00", ""),
    ("06/02/2026", ["VIR SEPA RECU DE SOCIETE DUPONT", "SALAIRE FEVRIER 2026 REF 778813"], "06/02/2026", "", f"2{NNBSP}312,45"),
    ("09/02/2026", ["CARTE 07/02 MAGASIN BRICOLAGE"], "09/02/2026", f"1{NBSP}189,00", ""),
    ("10/02/2026", ["LOYER FEVRIER"], "10/02/2026", f"1{NNBSP}050,00", ""),
]

# x of each column: Date left, Libellé left, Valeur left, Débit right edge, Crédit right edge.
COL_DATE, COL_LABEL, COL_VALUE, COL_DEBIT, COL_CREDIT = 50, 118, 360, 470, 545


def statement_header(c: canvas.Canvas, y: float) -> float:
    c.setFont("DejaVuSans-Bold", 9)
    c.drawString(COL_DATE, y, "Date")
    c.drawString(COL_LABEL, y, "Libellé")
    c.drawString(COL_VALUE, y, "Valeur")
    c.drawRightString(COL_DEBIT, y, "Débit")
    c.drawRightString(COL_CREDIT, y, "Crédit")
    return y - 16


def statement() -> None:
    # An embedded TrueType font: the standard 14 fonts have no narrow no-break space.
    for name, file in (("DejaVuSans", "DejaVuSans.ttf"), ("DejaVuSans-Bold", "DejaVuSans-Bold.ttf")):
        pdfmetrics.registerFont(TTFont(name, f"{FONTS}/{file}"))
    c = doc("excel-statement.pdf", "Relevé de compte")
    c.setFont("DejaVuSans-Bold", 16)
    c.drawString(50, H - 60, "Banque Exemple")
    c.setFont("DejaVuSans", 9)
    c.drawString(50, H - 76, "12 rue de la Paix, 75002 Paris")
    c.setFont("DejaVuSans-Bold", 12)
    c.drawString(330, H - 60, "RELEVÉ DE COMPTE")
    c.setFont("DejaVuSans", 9)
    c.drawString(330, H - 76, "Période du 1er janvier au 10 février 2026")
    c.drawString(330, H - 100, "M. Jean Exemple")
    c.drawString(330, H - 112, "8 avenue des Lilas")
    c.drawString(330, H - 124, "69003 Lyon")
    c.drawString(50, H - 150, "Compte courant n° 00012345678")
    c.drawString(50, H - 162, "IBAN FR76 3000 6000 0112 3456 7890 189")

    y = statement_header(c, H - 200)
    page = 1
    for i, (date, label, value, debit, credit) in enumerate(STATEMENT):
        if i == 20:
            c.setFont("DejaVuSans", 8)
            c.drawCentredString(W / 2, 30, "Page 1 / 2")
            c.showPage()
            page = 2
            y = statement_header(c, H - 70)
        c.setFont("DejaVuSans", 9)
        c.drawString(COL_DATE, y, date)
        c.drawString(COL_LABEL, y, label[0])
        if value:
            c.drawString(COL_VALUE, y, value)
        if debit:
            c.drawRightString(COL_DEBIT, y, debit)
        if credit:
            c.drawRightString(COL_CREDIT, y, credit)
        for extra in label[1:]:
            y -= 11
            c.drawString(COL_LABEL, y, extra)
        y -= 16
    c.setFont("DejaVuSans-Bold", 9)
    y -= 4
    c.drawString(COL_LABEL, y, "Total des opérations")
    c.drawRightString(COL_DEBIT, y, f"4{NNBSP}486,82")
    c.drawRightString(COL_CREDIT, y, f"7{NNBSP}549,70")
    y -= 16
    c.drawString(COL_LABEL, y, "Nouveau solde créditeur au 10/02/2026")
    c.drawRightString(COL_CREDIT, y, f"3{NNBSP}062,88")
    c.setFont("DejaVuSans", 8)
    c.drawString(50, y - 40, "Les opérations sont présentées par date de comptabilisation. En cas de question, contactez votre conseiller.")
    c.drawCentredString(W / 2, 30, f"Page {page} / 2")
    c.showPage()
    c.save()


# ------------------------------------------------------------------------------------------------
# Invoice (ruled grid)


def invoice() -> None:
    c = doc("excel-invoice.pdf", "Invoice 2026-0412")
    c.setFont("Helvetica-Bold", 22)
    c.drawString(50, H - 70, "INVOICE")
    c.setFont("Helvetica", 10)
    c.drawString(50, H - 92, "Northwind Tools Ltd, 4 Harbour Street, Bristol BS1 4QA")
    c.drawRightString(W - 50, H - 70, "Invoice no. 2026-0412")
    c.drawRightString(W - 50, H - 84, "Date: Dec 3, 2026")
    c.drawString(50, H - 130, "Bill to: Globex Corporation, 12 Industrial Avenue, Springfield")

    rows = [
        ["Item code", "Description", "Qty", "Unit price", "Amount"],
        ["00123", "Cordless drill 18 V", "4", "$129.00", "$516.00"],
        ["AB-1042", "Safety goggles", "25", "$6.90", "$172.50"],
        ["00987", "Workbench, oak top", "1", "$1,234.50", "$1,234.50"],
        ["SV-7", "-10% loyalty", "1", "($25.00)", "($25.00)"],
        ["Subtotal", "", "", "", "$1,898.00"],
        ["Tax rate", "", "", "20%", "$379.60"],
        ["Total due", "", "", "", "$2,277.60"],
    ]
    t = Table(rows, colWidths=[70, 190, 40, 80, 90], rowHeights=20)
    t.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 0.75, colors.black),
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#D9E2F3")),
                ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 10),
                ("FONT", (0, 1), (-1, -1), "Helvetica", 10),
                ("FONT", (0, -1), (-1, -1), "Helvetica-Bold", 10),
                ("ALIGN", (2, 0), (-1, -1), "RIGHT"),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("SPAN", (0, 5), (3, 5)),
                ("SPAN", (0, 6), (2, 6)),
                ("SPAN", (0, 7), (3, 7)),
            ]
        )
    )
    tw, th = t.wrapOn(c, W, H)
    t.drawOn(c, 50, H - 170 - th)
    c.setFont("Helvetica", 9)
    c.drawString(50, H - 200 - th, "Payment by bank transfer within thirty days. Thank you for your business.")
    c.showPage()
    c.save()


# ------------------------------------------------------------------------------------------------
# Price list (borderless, between paragraphs)

PRICES = [
    ("P-100", "Espresso beans, 1 kg", "bag", "24.90", "5.5 %", "2026-01-15"),
    ("P-101", "Filter coffee, 500 g", "bag", "11.40", "5.5 %", "2026-01-15"),
    ("P-205", "Ceramic cup", "piece", "6.00", "20 %", "2026-02-01"),
    ("P-310", "Grinder, burr", "piece", "189.00", "20 %", "2026-02-01"),
    ("P-311", "Espresso machine, dual boiler", "piece", "1,250.00", "20 %", "2026-03-10"),
    ("P-400", "Milk jug, 600 ml", "piece", "18.50", "20 %", "2026-03-10"),
    ("P-512", "Descaler, 6 doses", "box", "9.95", "20 %", "2026-03-10"),
]
PRICE_X = [50, 100, 300, 370, 450, 470]


def prices() -> None:
    c = doc("excel-prices.pdf", "Price list 2026")
    c.setFont("Helvetica-Bold", 18)
    c.drawString(50, H - 70, "Price list 2026")
    c.setFont("Helvetica", 10)
    text = [
        "These prices apply to every order placed from the date shown on each line. They are given in euros,",
        "before tax, and the VAT rate that applies is shown next to each price. Delivery is free above 150 euros.",
    ]
    for i, line in enumerate(text):
        c.drawString(50, H - 100 - 14 * i, line)
    y = H - 160
    c.setFont("Helvetica-Bold", 10)
    c.drawString(PRICE_X[0], y, "Ref")
    c.drawString(PRICE_X[1], y, "Product")
    c.drawString(PRICE_X[2], y, "Unit")
    c.drawRightString(PRICE_X[3] + 40, y, "Price (EUR)")
    c.drawRightString(PRICE_X[4], y, "VAT")
    c.drawString(PRICE_X[5], y, "Valid from")
    c.setFont("Helvetica", 10)
    for ref, product, unit, price, vat, date in PRICES:
        y -= 18
        c.drawString(PRICE_X[0], y, ref)
        c.drawString(PRICE_X[1], y, product)
        c.drawString(PRICE_X[2], y, unit)
        c.drawRightString(PRICE_X[3] + 40, y, price)
        c.drawRightString(PRICE_X[4], y, vat)
        c.drawString(PRICE_X[5], y, date)
    y -= 36
    after = [
        "Prices may change once a quarter. Ask for a quote for orders of more than twenty machines, and keep",
        "this list with your contract: it is the reference for every invoice sent during the year.",
    ]
    for i, line in enumerate(after):
        c.drawString(50, y - 14 * i, line)
    c.showPage()
    c.save()


def main() -> None:
    statement()
    invoice()
    prices()
    for n in ("excel-statement.pdf", "excel-invoice.pdf", "excel-prices.pdf"):
        print(OUT / n)


if __name__ == "__main__":
    main()
