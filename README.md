# 삼성생명 WM지역단 세미나 신청

VIP / 잡(JOB) 세미나 신청 페이지와 매일 아침 엑셀 발송 자동화.

## 구성
| 위치 | 설명 |
|---|---|
| `index.html` | 신청 페이지(정적, 빌드 없음). 지점 → FC → 구분 → 일정 → 고객 → 확인 |
| `vercel.json` | 보안 헤더 / 검색 제외 설정 |
| `supabase/migrations/` | DB 스키마와 샘플 일정 |
| `supabase/functions/seminar-api/` | 신청 API(Edge Function, 로그인 없이 호출, 검증·중복 차단·횟수 제한) |
| `scripts/build_xlsx.py` | 엑셀 생성(세미나별 시트, 열: 지점명/FC명/고객명) |

## 운영
- Supabase 프로젝트: `samsung-wm-seminar` (서울 리전)
- 세미나 일정 변경: `seminars` 테이블의 행을 수정/추가 (`is_open=false`면 신청 화면에서 숨김)
- 엑셀 발송: 매일 07:50(KST) 예약 작업이 직전 발송 이후 신규 신청분을 엑셀로 만들어 메일 발송하고 카카오톡으로 알림. 마지막 발송 시각은 `export_log`에 기록.
- 고객 이름은 개인정보이므로 저장소 접근 권한과 DB 접근을 관리자만 갖도록 유지.
