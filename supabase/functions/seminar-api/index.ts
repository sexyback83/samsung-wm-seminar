import { createClient } from "jsr:@supabase/supabase-js@2";

// 배포: verify_jwt=false
//  - 신청자는 로그인 없이 사용 (지점 + FC 이름 + 연락처가 본인 확인 키)
//  - 관리자는 이 함수가 직접 인증(비밀번호 해시는 DB app_admin 에만 저장, 서명 토큰 8시간)
// DB 쓰기는 이 함수만 service role 로 수행한다.

const BRANCHES = [
  "헤리티지 강남센터",
  "헤리티지 삼성센터",
  "헤리티지 서울센터",
  "타워펠리스FP",
  "타워펠리스 강남FP",
  "타워펠리스 반트FP",
];
const KINDS = ["VIP", "JOB"];
const MAX_CUSTOMERS = 4; // 신청자 1명이 일정 1개에 등록할 수 있는 고객 수
const ADMIN_TOKEN_MS = 8 * 60 * 60 * 1000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info, x-admin-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

class HttpError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}
function fail(status: number, msg: string): never {
  throw new HttpError(status, msg);
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

// ---------- 입력 검증 ----------
const NAME_RE = /^[\p{L}\p{N} ·.\-]{1,30}$/u;

function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!NAME_RE.test(s)) return null;
  if (/^[=+\-@.]/.test(s)) return null; // 엑셀 수식 주입 방지
  return s;
}
function cleanPhone(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\s-]/g, "");
  return /^0[0-9]{8,10}$/.test(s) ? s : null;
}
function cleanText(v: unknown, max: number, label: string): string {
  if (v == null || v === "") return "";
  if (typeof v !== "string") fail(400, `${label}을(를) 올바르게 입력해 주세요.`);
  // deno-lint-ignore no-control-regex
  const s = v.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (s.length > max) fail(400, `${label}은(는) ${max}자 이내로 입력해 주세요.`);
  return s;
}
function uuid(v: unknown, msg: string): string {
  if (typeof v !== "string" || !/^[0-9a-f-]{36}$/i.test(v)) fail(400, msg);
  return v;
}

// ---------- 바이트/암호 유틸 ----------
const enc = new TextEncoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64u = (u: Uint8Array) => b64(u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) =>
  unb64(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
function safeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

// 저장 형식: pbkdf2_sha256$<반복>$<salt b64>$<hash b64>
const DUMMY_HASH = "pbkdf2_sha256$210000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  try {
    const [scheme, iterStr, saltB64, hashB64] = stored.split("$");
    if (scheme !== "pbkdf2_sha256") return false;
    const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: unb64(saltB64), iterations: parseInt(iterStr, 10) },
      key,
      256,
    );
    return safeEqual(new Uint8Array(bits), unb64(hashB64));
  } catch {
    return false;
  }
}

async function ipHash(req: Request): Promise<string> {
  const ip = (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim();
  const buf = await crypto.subtle.digest("SHA-256", enc.encode("seminar-salt:" + ip));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

// ---------- 호출 횟수 제한 ----------
async function recent(kind: string, ip: string | null, minutes: number): Promise<number> {
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  let q = db.from("api_hits").select("id", { count: "exact", head: true }).eq("kind", kind).gte("created_at", since);
  if (ip) q = q.eq("ip_hash", ip);
  const { count } = await q;
  return count ?? 0;
}
async function hit(kind: string, ip: string) {
  await db.from("api_hits").insert({ kind, ip_hash: ip });
  if (Math.random() < 0.02) {
    await db.from("api_hits").delete().lt("created_at", new Date(Date.now() - 86_400_000).toISOString());
  }
}
async function limit(kind: string, ip: string, max: number, minutes: number) {
  if ((await recent(kind, ip, minutes)) >= max) {
    fail(429, "짧은 시간에 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.");
  }
}

// ---------- 관리자 인증 ----------
async function adminSecret(): Promise<string | null> {
  const { data } = await db.from("app_admin").select("pw_hash").eq("id", "admin").maybeSingle();
  return data?.pw_hash ?? null;
}
const hmacKey = (secret: string) =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

async function makeToken(secret: string): Promise<string> {
  const payload = b64u(enc.encode(JSON.stringify({ sub: "admin", exp: Date.now() + ADMIN_TOKEN_MS })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(payload)));
  return payload + "." + b64u(sig);
}
async function requireAdmin(req: Request) {
  const expired = "로그인이 만료되었습니다. 다시 로그인해 주세요.";
  const [p, s] = (req.headers.get("x-admin-token") ?? "").split(".");
  if (!p || !s) fail(401, expired);
  const secret = await adminSecret();
  if (!secret) fail(401, expired);
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), unb64u(s), enc.encode(p));
  } catch {
    ok = false;
  }
  if (!ok) fail(401, expired);
  let payload: { sub?: string; exp?: number } = {};
  try {
    payload = JSON.parse(new TextDecoder().decode(unb64u(p)));
  } catch {
    fail(401, expired);
  }
  if (payload.sub !== "admin" || !((payload.exp ?? 0) > Date.now())) fail(401, expired);
}

// ---------- 신청자 공통 ----------
function identity(body: any) {
  const branch = typeof body?.branch === "string" ? body.branch : "";
  if (!BRANCHES.includes(branch)) fail(400, "지점을 선택해 주세요.");
  const fc = cleanName(body?.fc_name);
  if (!fc) fail(400, "FC 이름을 올바르게 입력해 주세요.");
  const phone = cleanPhone(body?.fc_phone);
  if (!phone) fail(400, "연락처는 '-' 없이 숫자만 입력해 주세요. (예: 01012345678)");
  return { branch, fc, phone };
}
function requireConsent(body: any) {
  if (body?.consent !== true) fail(400, "소속·이름·연락처 입력 책임 고지에 동의해 주세요.");
}
async function openSeminar(id: unknown) {
  const sid = uuid(id, "세미나 일정을 선택해 주세요.");
  const { data, error } = await db
    .from("seminars")
    .select("id")
    .eq("id", sid)
    .eq("is_open", true)
    .gt("starts_at", new Date().toISOString())
    .maybeSingle();
  if (error || !data) fail(400, "신청할 수 없는 세미나입니다. 일정을 다시 선택해 주세요.");
  return data;
}
type Who = { branch: string; fc: string; phone: string };
async function myRows(seminarId: string, who: Who) {
  const { data, error } = await db
    .from("seminar_applications")
    .select("id, customer_name, created_at, updated_at, prev_customer_name")
    .eq("seminar_id", seminarId)
    .eq("branch", who.branch)
    .eq("fc_name", who.fc)
    .eq("fc_phone", who.phone)
    .is("cancelled_at", null)
    .order("id", { ascending: true });
  if (error) fail(500, "고객 명단을 불러오지 못했습니다. 다시 시도해 주세요.");
  return data ?? [];
}
const pub = (rows: { id: number; customer_name: string }[]) =>
  rows.map((r) => ({ id: r.id, customer_name: r.customer_name }));

async function lastCutoff(): Promise<Date | null> {
  const { data } = await db.from("export_log").select("cutoff_at").order("cutoff_at", { ascending: false }).limit(1)
    .maybeSingle();
  return data ? new Date(data.cutoff_at) : null;
}

// ---------- 신청자 동작 ----------
async function actList(body: any, ip: string) {
  const who = identity(body);
  const sem = await openSeminar(body?.seminar_id);
  await limit("lookup", ip, 60, 10);
  await hit("lookup", ip);
  return json({ ok: true, max: MAX_CUSTOMERS, customers: pub(await myRows(sem.id, who)) });
}

async function actCreate(body: any, ip: string) {
  requireConsent(body);
  const who = identity(body);
  const sem = await openSeminar(body?.seminar_id);
  const raw: unknown[] = Array.isArray(body?.customers) ? body.customers : [];
  if (raw.length < 1 || raw.length > MAX_CUSTOMERS) fail(400, `고객은 1~${MAX_CUSTOMERS}명까지 입력할 수 있습니다.`);
  const names: string[] = [];
  for (const c of raw) {
    const n = cleanName(c);
    if (!n) fail(400, "고객 이름은 한글/영문/숫자 30자 이내로 입력해 주세요.");
    if (!names.includes(n)) names.push(n);
  }
  await limit("write", ip, 40, 10);

  const existing = await myRows(sem.id, who);
  const have = new Set(existing.map((r) => r.customer_name));
  const fresh = names.filter((n) => !have.has(n));
  const duplicates = names.length - fresh.length;
  if (existing.length + fresh.length > MAX_CUSTOMERS) {
    fail(400, `고객은 한 일정에 최대 ${MAX_CUSTOMERS}명까지 등록할 수 있습니다. (현재 ${existing.length}명 등록)`);
  }
  if (fresh.length) {
    const now = new Date().toISOString();
    const submission = crypto.randomUUID();
    const { error } = await db.from("seminar_applications").insert(
      fresh.map((customer_name) => ({
        submission_id: submission,
        seminar_id: sem.id,
        branch: who.branch,
        fc_name: who.fc,
        fc_phone: who.phone,
        customer_name,
        ip_hash: ip,
        consented_at: now,
      })),
    );
    if (error) {
      if (error.code === "23505") fail(409, "이미 등록된 고객이 있습니다. 명단을 확인해 주세요.");
      fail(500, "저장 중 오류가 발생했습니다. 다시 시도해 주세요.");
    }
    await hit("write", ip);
  }
  return json({ ok: true, saved: fresh.length, duplicates, max: MAX_CUSTOMERS, customers: pub(await myRows(sem.id, who)) });
}

async function actUpdate(body: any, ip: string) {
  requireConsent(body);
  const who = identity(body);
  const sem = await openSeminar(body?.seminar_id);
  const raw: any[] = Array.isArray(body?.changes) ? body.changes : [];
  if (raw.length < 1 || raw.length > MAX_CUSTOMERS) fail(400, "변경할 고객을 선택해 주세요.");
  await limit("write", ip, 40, 10);

  const rows = await myRows(sem.id, who);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const finalNames = new Map(rows.map((r) => [r.id, r.customer_name]));
  const todo: { row: (typeof rows)[number]; name: string }[] = [];
  for (const c of raw) {
    const id = Number(c?.id);
    const row = byId.get(id);
    if (!row) fail(404, "변경할 수 없는 고객입니다. 명단을 새로고침해 주세요.");
    const name = cleanName(c?.customer_name);
    if (!name) fail(400, "고객 이름은 한글/영문/숫자 30자 이내로 입력해 주세요.");
    finalNames.set(id, name);
    if (name !== row.customer_name) todo.push({ row, name });
  }
  if (new Set(finalNames.values()).size !== finalNames.size) {
    fail(400, "같은 이름의 고객이 이미 등록되어 있습니다.");
  }

  const cutoff = await lastCutoff();
  const now = new Date();
  for (const { row, name } of todo) {
    // 직전 발송에 이미 포함된 행이면 '변경 전 이름'을 남겨 엑셀에 변경 내역으로 표시
    let prev: string | null = row.prev_customer_name;
    if (cutoff && new Date(row.created_at) <= cutoff) {
      if (!(new Date(row.updated_at) > cutoff)) prev = row.customer_name;
    } else {
      prev = null;
    }
    const { error } = await db
      .from("seminar_applications")
      .update({ customer_name: name, prev_customer_name: prev, updated_at: now.toISOString(), consented_at: now.toISOString() })
      .eq("id", row.id)
      .eq("seminar_id", sem.id)
      .eq("branch", who.branch)
      .eq("fc_name", who.fc)
      .eq("fc_phone", who.phone)
      .is("cancelled_at", null);
    if (error) {
      if (error.code === "23505") fail(409, "같은 이름의 고객이 이미 등록되어 있습니다.");
      fail(500, "변경 중 오류가 발생했습니다. 다시 시도해 주세요.");
    }
  }
  if (todo.length) await hit("write", ip);
  return json({ ok: true, changed: todo.length, max: MAX_CUSTOMERS, customers: pub(await myRows(sem.id, who)) });
}

async function actCancel(body: any, ip: string) {
  const who = identity(body);
  const sem = await openSeminar(body?.seminar_id);
  const ids: number[] = (Array.isArray(body?.ids) ? body.ids : []).map(Number).filter((n: number) => Number.isInteger(n));
  if (ids.length < 1 || ids.length > MAX_CUSTOMERS) fail(400, "취소할 고객을 선택해 주세요.");
  await limit("write", ip, 40, 10);

  const rows = await myRows(sem.id, who);
  const mine = ids.filter((id) => rows.some((r) => r.id === id));
  if (!mine.length) fail(404, "취소할 수 있는 고객이 없습니다. 명단을 새로고침해 주세요.");
  const now = new Date().toISOString();
  const { error } = await db
    .from("seminar_applications")
    .update({ cancelled_at: now, updated_at: now })
    .in("id", mine)
    .eq("seminar_id", sem.id)
    .eq("branch", who.branch)
    .eq("fc_name", who.fc)
    .eq("fc_phone", who.phone)
    .is("cancelled_at", null);
  if (error) fail(500, "취소 중 오류가 발생했습니다. 다시 시도해 주세요.");
  await hit("write", ip);
  return json({ ok: true, cancelled: mine.length, max: MAX_CUSTOMERS, customers: pub(await myRows(sem.id, who)) });
}

// ---------- 관리자 동작 ----------
async function actAdminLogin(body: any, ip: string) {
  const aid = typeof body?.id === "string" ? body.id.trim() : "";
  const pw = typeof body?.password === "string" ? body.password : "";
  if (!aid || !pw || aid.length > 50 || pw.length > 200) fail(400, "아이디와 비밀번호를 입력해 주세요.");
  if ((await recent("admin_fail", ip, 15)) >= 5 || (await recent("admin_fail", null, 15)) >= 60) {
    fail(429, "로그인 시도가 너무 많습니다. 15분 뒤에 다시 시도해 주세요.");
  }
  const { data: row } = await db.from("app_admin").select("id, pw_hash").eq("id", aid).maybeSingle();
  const pwOk = await verifyPassword(pw, row?.pw_hash ?? DUMMY_HASH); // 계정이 없어도 같은 시간 소요
  if (!row || !pwOk) {
    await hit("admin_fail", ip);
    fail(401, "아이디 또는 비밀번호가 올바르지 않습니다.");
  }
  return json({ ok: true, token: await makeToken(row.pw_hash) });
}

async function actAdminList() {
  const { data, error } = await db.rpc("admin_seminar_list");
  if (error) fail(500, "일정을 불러오지 못했습니다.");
  return json({
    ok: true,
    seminars: (data ?? []).map((s: any) => ({ ...s, applicants: Number(s.applicants) })),
  });
}

async function actAdminSave(body: any) {
  const s = body?.seminar ?? {};
  const kind = KINDS.includes(s.kind) ? (s.kind as string) : fail(400, "구분(VIP/JOB)을 선택해 주세요.");
  const title = cleanText(s.title, 60, "제목") || (kind === "VIP" ? "VIP 세미나" : "잡 세미나");
  const venue = cleanText(s.venue, 80, "장소") || null;
  const instructor = cleanText(s.instructor, 30, "강사") || null;
  if (typeof s.starts_at !== "string" || Number.isNaN(Date.parse(s.starts_at))) fail(400, "일시를 입력해 주세요.");
  const starts_at = new Date(s.starts_at).toISOString();
  const is_open = s.is_open !== false;
  const row = { kind, title, venue, instructor, starts_at, is_open };

  if (s.id) {
    const id = uuid(s.id, "잘못된 일정입니다.");
    const { data, error } = await db.from("seminars").update(row).eq("id", id).select("id").maybeSingle();
    if (error) fail(500, "저장 중 오류가 발생했습니다.");
    if (!data) fail(404, "일정을 찾을 수 없습니다.");
  } else {
    const { error } = await db.from("seminars").insert(row);
    if (error) fail(500, "저장 중 오류가 발생했습니다.");
  }
  return await actAdminList();
}

async function actAdminDelete(body: any) {
  const id = uuid(body?.id, "잘못된 일정입니다.");
  const { count, error: cErr } = await db
    .from("seminar_applications")
    .select("id", { count: "exact", head: true })
    .eq("seminar_id", id);
  if (cErr) fail(500, "삭제할 수 없습니다. 다시 시도해 주세요.");
  if ((count ?? 0) > 0) {
    fail(409, "신청 내역이 있는 일정은 삭제할 수 없습니다. '신청 접수' 체크를 해제해 숨겨 주세요.");
  }
  const { error } = await db.from("seminars").delete().eq("id", id);
  if (error) fail(500, "삭제 중 오류가 발생했습니다.");
  return await actAdminList();
}

// ---------- 진입점 ----------
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  try {
    if (req.method === "GET") {
      const { data, error } = await db
        .from("seminars")
        .select("id, kind, title, starts_at, venue, instructor")
        .eq("is_open", true)
        .gt("starts_at", new Date().toISOString())
        .order("starts_at", { ascending: true });
      if (error) fail(500, "일정을 불러오지 못했습니다.");
      return json({ ok: true, branches: BRANCHES, max: MAX_CUSTOMERS, seminars: data });
    }
    if (req.method !== "POST") fail(405, "허용되지 않는 요청입니다.");

    const text = await req.text();
    if (text.length > 20_000) fail(413, "요청이 너무 큽니다.");
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      fail(400, "잘못된 요청입니다.");
    }
    const action = typeof body?.action === "string" ? body.action : "";
    if (!action) fail(400, "페이지가 오래되었습니다. 새로고침한 뒤 다시 시도해 주세요.");

    // 허니팟: 봇이 채우는 숨김 필드
    if (body?.website && ["create", "update", "cancel"].includes(action)) {
      return json({ ok: true, saved: 0, duplicates: 0, customers: [] });
    }

    const ip = await ipHash(req);
    switch (action) {
      case "list": return await actList(body, ip);
      case "create": return await actCreate(body, ip);
      case "update": return await actUpdate(body, ip);
      case "cancel": return await actCancel(body, ip);
      case "admin_login": return await actAdminLogin(body, ip);
      case "admin_seminars": await requireAdmin(req); return await actAdminList();
      case "admin_seminar_save": await requireAdmin(req); return await actAdminSave(body);
      case "admin_seminar_delete": await requireAdmin(req); return await actAdminDelete(body);
      default: fail(400, "알 수 없는 요청입니다.");
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: "처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요." }, 500);
  }
});
