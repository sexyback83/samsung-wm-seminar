"""세미나 신청 엑셀 생성.

사용법: python3 build_xlsx.py rows.json out.xlsx

rows.json 항목(daily_export() 결과의 행):
  {"kind": "VIP"|"JOB", "starts_kst": "YYYY-MM-DD HH:MM", "branch", "fc_name",
   "customer_name", "prev_customer_name", "status": "new"|"changed"|"cancelled"|"existing"}
 - new       : 직전 발송 이후 새로 접수된 신청(신규 추가)
 - changed   : 직전 발송에 포함됐던 고객의 이름이 그 뒤에 바뀜(변경) → '이전 → 변경' 으로 표시
 - cancelled : 직전 발송에 포함됐던 고객이 그 뒤에 취소됨(취소)
 - existing  : 직전 발송 때까지 접수돼 있고 그대로인 신청(기존 신청)

세미나(구분+일정)마다 시트 1개. 시트 안에서 열은 지점명/FC명/고객명으로 고정하고,
'신규 추가' → '변경' → '취소' → '기존 신청' 블록으로 구분해서 적는다.
'신규 추가'와 '기존 신청'은 비어 있어도 항상 표시하고, '변경'/'취소'는 있을 때만 표시한다.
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
BLUE = "0B4EA2"  # 열 제목
FONT = "맑은 고딕"

# (상태, 제목, 띠 색, 행 색, 항상 표시)
BLOCKS = [
    ("new", "신규 추가", "FFE699", "FFF8E1", True),
    ("changed", "변경", "F8CBAD", "FDEBDD", False),
    ("cancelled", "취소", "D0CECE", "F2F2F2", False),
    ("existing", "기존 신청", "D9E2F3", None, True),
]


def branch_key(b):
    return BRANCH_ORDER.index(b) if b in BRANCH_ORDER else len(BRANCH_ORDER)


def sheet_title(kind, starts):
    date, time = starts.split(" ")
    return f"{'VIP' if kind == 'VIP' else '잡'} {date[5:]} {time[:2]}시"


def put(ws, r, c, value, bold=False, fill=None, color="000000", italic=False,
        strike=False, align="center"):
    cell = ws.cell(row=r, column=c, value=value)
    cell.data_type = "s"  # 이름이 '=' 등으로 시작해도 수식으로 해석되지 않게 문자열로 고정
    cell.border = BORDER
    cell.alignment = Alignment(horizontal=align, vertical="center")
    cell.font = Font(name=FONT, size=11, bold=bold, italic=italic, strike=strike, color=color)
    if fill:
        cell.fill = PatternFill("solid", fgColor=fill)
    return cell


def band(ws, r, text, fill):
    """A~C 열을 가로로 합친 구분 띠."""
    for c in range(1, 4):
        put(ws, r, c, text if c == 1 else None, bold=True, fill=fill, align="left")
    ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=3)


def shown_name(status, row):
    prev = (row.get("prev_customer_name") or "").strip()
    if status == "changed" and prev:
        return f"{prev} → {row['customer_name']}"
    if status == "cancelled" and prev:
        return prev  # 직전 발송에 나갔던 이름
    return row["customer_name"]


def block(ws, r, status, title, rows, band_fill, row_fill):
    band(ws, r, f"■ {title} {len(rows)}명", band_fill)
    r += 1
    if not rows:
        for c in range(1, 4):
            put(ws, r, c, "(없음)" if c == 1 else None, italic=True, color="808080",
                align="left")
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=3)
        return r + 1
    strike = status == "cancelled"
    color = "808080" if strike else "000000"
    for row in rows:
        put(ws, r, 1, row["branch"], fill=row_fill, strike=strike, color=color)
        put(ws, r, 2, row["fc_name"], fill=row_fill, strike=strike, color=color)
        put(ws, r, 3, shown_name(status, row), fill=row_fill, strike=strike, color=color)
        r += 1
    return r


def sort_rows(items):
    return sorted(items, key=lambda x: (branch_key(x["branch"]), x["fc_name"],
                                        x["customer_name"]))


def write_header(ws):
    for c, name in enumerate(HEADERS, start=1):
        put(ws, 1, c, name, bold=True, fill=BLUE, color="FFFFFF")
    for col, width in zip("ABC", (22, 14, 22)):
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
        r = 2
        for status, title, band_fill, row_fill, always in BLOCKS:
            part = sort_rows([x for x in items if (x.get("status") or "existing") == status])
            if part or always:
                r = block(ws, r, status, title, part, band_fill, row_fill)
    wb.save(dst)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
