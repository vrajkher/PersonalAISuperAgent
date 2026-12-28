"""Local transformations, with numeric cells and a deliberately small formula grammar."""
import io
import json
import re
import subprocess
from decimal import Decimal


def workbook(text):
    import xlsxwriter
    from xlsxwriter.utility import xl_cell_to_rowcol
    out = io.BytesIO()
    book = xlsxwriter.Workbook(out, {'in_memory': True, 'strings_to_urls': False, 'strings_to_formulas': False})
    sheet = book.add_worksheet('Report')
    sheet.freeze_panes(1, 0)
    header = book.add_format({'bold': True, 'bg_color': '#174741', 'font_color': 'white', 'text_wrap': True})
    plain = book.add_format({'text_wrap': True, 'valign': 'top'})
    numbers = {}
    i = width = 0
    for line in text.splitlines():
        line = line.strip()
        if not line or re.fullmatch(r'[| :\-]+', line):
            continue
        cells = line[1:-1].split('|') if line.startswith('|') and line.endswith('|') else [line]
        if len(cells) > 128 or i >= 20000:
            raise ValueError('Too many cells')
        width = max(width, len(cells))
        for j, raw in enumerate(cells):
            cell = raw.strip()[:32767]
            formula = re.fullmatch(r'=(SUM|AVERAGE|MIN|MAX|COUNT)\(([A-Z]{1,2}[1-9]\d{0,4}):([A-Z]{1,2}[1-9]\d{0,4})\)', cell, re.I)
            if formula:
                op, start, end = [s.upper() for s in formula.groups()]
                a, col = xl_cell_to_rowcol(start)
                b, last = xl_cell_to_rowcol(end)
                if a > b or b >= i or col != last or last >= width:
                    raise ValueError('Require an earlier single-column range')
                values = [numbers[r, col] for r in range(a, b + 1) if (r, col) in numbers]
                if not values and op != 'COUNT':
                    raise ValueError('No numbers')
                if op == 'COUNT':
                    total = Decimal(len(values))
                elif op == 'AVERAGE':
                    total = sum(values) / len(values)
                else:
                    total = {'SUM': sum, 'MIN': min, 'MAX': max}[op](values)
                numbers[i, j] = total
                sheet.write_formula(i, j, cell.upper(), plain, float(total))
            elif i and re.fullmatch(r'-?(?:0|[1-9]\d*)(?:\.\d+)?', cell) and len(cell) <= 15:
                numbers[i, j] = Decimal(cell)
                sheet.write_number(i, j, float(cell), plain)
            else:
                sheet.write_string(i, j, cell, plain if i else header)
        i += 1
    if not i:
        raise ValueError('Empty report')
    sheet.set_column(0, width - 1, 30)
    sheet.set_row(0, 30)
    book.close()
    return out.getvalue()


def word(text):
    from docx import Document
    doc = Document()
    for line in text.splitlines():
        if line.startswith('# '):
            doc.add_heading(line[2:], 1)
        elif line.startswith('- '):
            doc.add_paragraph(line[2:], style='List Bullet')
        else:
            doc.add_paragraph(line)
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def slides(text):
    from pptx import Presentation
    from pptx.util import Inches, Pt
    from pptx.dml.color import RGBColor
    deck = Presentation()
    deck.slide_width = Inches(13.33)
    blocks = re.split(r'(?m)^---\s*$', text)
    if len(blocks) > 25:
        raise ValueError('Too many slides')
    for i, block in enumerate(blocks, 1):
        lines = [x.strip('# -') for x in block.splitlines() if x.strip()]
        if not lines or len(lines) > 8 or len(lines[0]) > 90 or len(block) > 850:
            raise ValueError('Slide too large')
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        for y, h, size, content, color in [
            (0.5, 1.4, 32, lines[0], '154A42'), (2, 4.6, 20, '\n'.join(lines[1:]), '263B4A'),
            (6.85, .45, 13, f'{i:02}   /   {len(blocks):02}', '187464')]:
            frame = slide.shapes.add_textbox(Inches(.8), Inches(y), Inches(11.7), Inches(h)).text_frame
            frame.word_wrap = True
            frame.text = content
            for p in frame.paragraphs:
                p.font.size = Pt(size)
                p.font.bold = size == 32
                p.font.color.rgb = RGBColor.from_string(color)
                p.space_after = Pt(12)
    out = io.BytesIO()
    deck.save(out)
    return out.getvalue()


def preview(data, page):
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(data)
    if page < 1 or page > len(pdf):
        raise ValueError('Missing page')
    p = pdf[page - 1]
    out = io.BytesIO()
    p.render(scale=min(2, 1800 / max(p.get_size()))).to_pil().save(out, format='PNG')
    return out.getvalue()


def inspect_image(data):
    from PIL import Image
    image = Image.open(io.BytesIO(data))
    if image.width * image.height > 16000000 or image.format not in ('PNG','JPEG'):
        raise ValueError('Unsupported image')
    image.thumbnail((2000, 2000))
    image = image.convert('RGB')
    out = io.BytesIO()
    image.save(out, format='PNG')
    rows = subprocess.run(['tesseract','stdin','stdout','-l','eng+guj','tsv'],input=out.getvalue(),
                          capture_output=True, check=True, timeout=18).stdout.decode().splitlines()
    words = []
    for row in rows[1:]:
        fields = row.split('\t', 11)
        if len(fields)==12 and fields[-1].strip():
            words.append([fields[-1], *map(int, fields[6:10])])
    palette = image.resize((3,3))
    return json.dumps({'size':image.size, 'gridRGB':[palette.getpixel((i%3,i//3)) for i in range(9)],
                       'textXYWH':words[:200]},ensure_ascii=False)
