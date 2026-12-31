"""Synthetic, local test inputs only. No macros or external links."""
from pathlib import Path
import sys
from openpyxl import Workbook
from openpyxl.styles import PatternFill, Font
from openpyxl.utils import get_column_letter

folder = Path(sys.argv[1]).resolve()
assert folder.name == "project" and folder.parent.name.startswith("wpsprobe-")
tag = "QC-" + folder.parent.name
palette = ("1865C7", "D94D37", "1C9960", "6541AD")
colors = "".join(r"\red%d\green%d\blue%d;" % tuple(bytes.fromhex(c)) for c in ("0000FF", "FF0000", "00FF00", "FF00FF"))
lines = [r"{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}{\colortbl ;" + colors + r"}\f0\fs26 "]
for i in range(360):
    lines.append(r"\pard\sa0\highlight%d %s    %03d    %s\highlight0\par" %
                 (1 + (i*7+i//4) % 4, tag, i, "W" * (i*9%17+3)))
lines.append("}")
with (folder / (tag + ".rtf")).open("x",encoding="ascii") as out:
    out.write("\n".join(lines))

book = Workbook()
sheet = book.active
sheet.title = "QC-Sheet"
for col in range(1, 5):
    sheet.column_dimensions[get_column_letter(col)].width = 28
for i in range(120):
    for col in range(4):
        cell = sheet.cell(i + 1, col + 1, f"{tag} {i:03} {col}")
        cell.fill = PatternFill("solid",fgColor="FF" + palette[(i*7+i//4+col)%4])
        cell.font = Font(color="FFFFFFFF")
with (folder / (tag + ".xlsx")).open("xb") as out:
    book.save(out)
