#!/usr/bin/env python3
"""세미나 신청 엑셀 생성.

사용법: python3 build_xlsx.py rows.json out.xlsx
rows.json: [{"kind":"VIP|JOB","starts_kst":"2026-12-16 19:00","branch":"...","fc_name":"...","customer_name":"..."}, ...]
시트: 세미나(구분+일정)별 1개, 열은 지점명 / FC명 / 고객명 3개 고정.
"""
import json
import sys
from collections import OrderedDict

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

BRANCH_ORDER = [
    "헤리티지 강남센터", "헤리티지 삼성센터", "헤리티지 서울센터",
    "타워펠리스FP", "타워펠리스 강남FP", "타워펠리스 반트FP",
]
HEADERS = ["지점명", "FC명", "고객명"]
THIN = Side(style="thin", color="BFC8D6")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)


def branch_key(b):
    return BRANCH_ORDER.index(b) if b in BRANCH_ORDER else len(BRANCH_ORDER)


def sheet_title(kind, starts):
    date, time = starts.split(" ")
    label = "VIP" if kind == "VIP" else "잡"
    return f"{label} {date[5:]} {time[:2]}시"  # 예) VIP 12-16 19시


def put(ws, r, c, value, bold=False, fill=None):
    cell = ws.cell(row=r, column=c, value=value)
    cell.data_type = "s"  # 수식으로 해석되지 않도록 문자열 고정
    cell.border = BORDER
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.font = Font(name="맑은 고딕", size=11, bold=bold, color="FFFFFF" if bold else "000000")
    if fill:
        cell.fill = PatternFill("solid", fgColor=fill)


def fill_sheet(ws, rows):
    for c, name in enumerate(HEADERS, start=1):
        put(ws, 1, c, name, bold=True, fill="0B4EA2")
    for r, row in enumerate(rows, start=2):
        put(ws, r, 1, row["branch"])
        put(ws, r, 2, row["fc_name"])
        put(ws, r, 3, row["customer_name"])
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
        fill_sheet(wb.create_sheet("신규 신청 없음"), [])
    for (kind, starts), items in groups.items():
        items.sort(key=lambda x: (branch_key(x["branch"]), x["fc_name"], x["customer_name"]))
        fill_sheet(wb.create_sheet(sheet_title(kind, starts)), items)
    wb.save(dst)
    print(f"saved {dst}: {len(rows)} rows, {len(groups)} sheets")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
