"""Bounded conversion of private uploads. stdin and stdout carry data, never paths."""
import csv
import html
import io
import re
import resource
import subprocess
import sys
import zipfile
from decimal import Decimal

resource.setrlimit(resource.RLIMIT_CPU, (25, 25))
resource.setrlimit(resource.RLIMIT_AS, (1024**3, 1024**3))
kind = sys.argv[1]
data = sys.stdin.buffer.read(10 * 1024**2 + 1)
if len(data) > 10 * 1024**2:
    raise ValueError("Too large")
source = io.BytesIO(data)
if kind in ("xlsx", "docx"):
    with zipfile.ZipFile(source) as archive:
        if sum(x.file_size for x in archive.infolist()) > 40 * 1024**2:
            raise ValueError("Too large")

def table(rows):
    totals = {}
    for i, row in enumerate(rows, 1):
        if i > 20000 or len(row) > 256:
            raise ValueError("Too many cells")
        fields = [str(v) if v is not None else "" for v in row]
        for j, value in enumerate(fields, 1):
            if re.fullmatch(r"-?\d{1,16}(\.\d{1,6})?", value):
                totals[j] = totals.get(j, Decimal(0)) + Decimal(value)
        print(i, *fields, sep="\t")
    print("Numeric column sums (including any subtotal rows)", totals)

if kind == "xlsx":
    import openpyxl
    for sheet in openpyxl.load_workbook(source, read_only=True, data_only=True).worksheets:
        print("Sheet", sheet.title)
        table(sheet.values)
elif kind == "csv":
    table(csv.reader(io.StringIO(data.decode("utf-8-sig"))))
elif kind == "pdf":
    from pypdf import PdfReader
    for index, page in enumerate(PdfReader(source).pages, 1):
        print("Page", index, page.extract_text())
elif kind == "docx":
    import docx
    doc = docx.Document(source)
    for para in doc.paragraphs:
        print(para.text)
    for grid in doc.tables:
        table(([cell.text for cell in row.cells] for row in grid.rows))
elif kind in ("jpg", "jpeg", "png"):
    subprocess.run(["tesseract", "stdin", "stdout", "-l", "eng+guj"], input=data, check=True)
elif kind == "workbook":
    import openpyxl
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = "Report"
    sheet.freeze_panes = "A2"
    for line in data.decode().splitlines():
        line = line.strip()
        if not line or re.fullmatch(r"[| :\-]+", line):
            continue
        cells = line[1:-1].split("|") if line.startswith("|") and line.endswith("|") else [line]
        if len(cells)>128:
            cells=[line]
        row=sheet.max_row+1 if sheet.cell(1,1).value is not None else 1
        for i, value in enumerate(cells,1):
            cell=sheet.cell(row,i,value.strip()[:32767])
            cell.data_type="s"
            cell.alignment=openpyxl.styles.Alignment(wrap_text=True,vertical="top")
            sheet.column_dimensions[get_column_letter(i)].width=42
            if row==1:
                cell.font=Font(bold=True,color='FFFFFF')
                cell.fill=PatternFill('solid',fgColor='174B41')
    out=io.BytesIO()
    book.save(out)
    sys.stdout.buffer.write(out.getvalue())
elif kind == "report":
    from weasyprint import HTML
    markup = '<meta charset="utf-8"><style>body{font:12pt sans-serif;white-space:pre-wrap;overflow-wrap:anywhere}</style>'
    sys.stdout.buffer.write(HTML(string=markup + html.escape(data.decode())).write_pdf())
elif kind in ("md", "txt"):
    print(data.decode("utf-8-sig"))
else:
    raise ValueError("Unsupported format")
