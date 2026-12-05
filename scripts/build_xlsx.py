"""세미나 신청 엑셀 생성.

사용법: python3 build_xlsx.py rows.json out.xlsx

rows.json 항목: {"kind": "VIP"|"JOB", "starts_kst": "YYYY-MM-DD HH:MM",
                "branch", "fc_name", "customer_name", "status": "new"|"existing"}
 - new      : 직전 발송 이후 추가된 신청(신규 추가)
 - existing : 직전 발송 때까지 이미 접수돼 있던 신청(기존 신청)

세미나(구분+일정)마다 시트 1개. 시트 안에서 열은 지점명/FC명/고객명으로 고정하고,
'신규 추가' 블록 → '기존 신청' 블록 순서로 구분해서 적는다.
"""
import json
import sys
from collections import OrderedDict

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

BRANCH_ORDER = ["헤리티지 강남센터", "헤리티지 삼성센터", "헤리티지 서울센터",
                "타워펠리스FP", "타워펠리스 강남FP", "타워펠리스 반트FP"]
HEADERS = ["지점명", "FC명", "고객명"]
THIN = Side(style="thin", color="BFC8D6")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
BLUE = "0B4EA2"     # 열 제목
NEW_BAND = "FFE699"  # '신규 추가' 띠
NEW_ROW = "FFF8E1"   # 신규 행
OLD_BAND = "D9E2F3"  # '기존 신청' 띠
FONT = "맑은 고딕"


def branch_key(b):
    return BRANCH_ORDER.index(b) if b in BRANCH_ORDER else len(BRANCH_ORDER)


def sheet_title(kind, starts):
    date, time = starts.split(" ")
    return f"{'VIP' if kind == 'VIP' else '잡'} {date[5:]} {time[:2]}시"


def put(ws, r, c, value, bold=False, fill=None, color="000000", italic=False,
        align="center"):
    cell = ws.cell(row=r, column=c, value=value)
    cell.data_type = "s"  # 이름이 '=' 등으로 시작해도 수식으로 해석되지 않게 문자열로 고정
    cell.border = BORDER
    cell.alignment = Alignment(horizontal=align, vertical="center")
    cell.font = Font(name=FONT, size=11, bold=bold, italic=italic, color=color)
    if fill:
        cell.fill = PatternFill("solid", fgColor=fill)
    return cell


def band(ws, r, text, fill):
    """A~C 열을 가로로 합친 구분 띠."""
    for c in range(1, 4):
        put(ws, r, c, text if c == 1 else None, bold=True, fill=fill, align="left")
    ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=3)


def block(ws, r, title, rows, band_fill, row_fill=None):
    band(ws, r, f"■ {title} {len(rows)}명", band_fill)
    r += 1
    if not rows:
        for c in range(1, 4):
            put(ws, r, c, "(없음)" if c == 1 else None, italic=True, color="808080",
                align="left")
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=3)
        return r + 1
    for row in rows:
        put(ws, r, 1, row["branch"], fill=row_fill)
        put(ws, r, 2, row["fc_name"], fill=row_fill)
        put(ws, r, 3, row["customer_name"], fill=row_fill)
        r += 1
    return r


def sort_rows(items):
    return sorted(items, key=lambda x: (branch_key(x["branch"]), x["fc_name"],
                                        x["customer_name"]))


def write_header(ws):
    for c, name in enumerate(HEADERS, start=1):
        put(ws, 1, c, name, bold=True, fill=BLUE, color="FFFFFF")
    for col, width in zip("ABC", (22, 14, 16)):
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "A2"


def main(src, dst):
    with open(src, encoding="utf-8") as f:
        rows = json.load(f)
    groups = OrderedDict()
    for row in sorted(rows, key=lambda x: (x["starts_kst"], x["kind"])):
        groups.setdefault((row["kind"], row["starts_kst"]), []).append(row)

    wb = Workbook()
    wb.remove(wb.active)
    if not groups:
        write_header(wb.create_sheet("신청 없음"))
    for (kind, starts), items in groups.items():
        ws = wb.create_sheet(sheet_title(kind, starts))
        write_header(ws)
        new = sort_rows([x for x in items if x.get("status") == "new"])
        old = sort_rows([x for x in items if x.get("status") != "new"])
        r = block(ws, 2, "신규 추가", new, NEW_BAND, NEW_ROW)
        block(ws, r, "기존 신청", old, OLD_BAND)
    wb.save(dst)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
