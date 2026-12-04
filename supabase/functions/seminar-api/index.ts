import { createClient } from "jsr:@supabase/supabase-js@2";

// 배포: verify_jwt=false (로그인 없이 신청). 쓰기는 이 함수만 service role로 수행한다.

const BRANCHES = [
  "헤리티지 강남센터",
  "헤리티지 삼성센터",
  "헤리티지 서울센터",
  "타워펠리스FP",
  "타워펠리스 강남FP",
  "타워펠리스 반트FP",
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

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

const NAME_RE = /^[\p{L}\p{N} ·.\-]{1,30}$/u;

function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!NAME_RE.test(s)) return null;
  if (/^[=+\-@.]/.test(s)) return null; // 엑셀 수식 주입 방지
  return s;
}

async function ipHash(req: Request): Promise<string> {
  const ip = (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim();
  const data = new TextEncoder().encode("seminar-salt:" + ip);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  if (req.method === "GET") {
    const { data, error } = await db
      .from("seminars")
      .select("id, kind, title, starts_at, venue")
      .eq("is_open", true)
      .gt("starts_at", new Date().toISOString())
      .order("starts_at", { ascending: true });
    if (error) return json({ ok: false, error: "일정을 불러오지 못했습니다." }, 500);
    return json({ ok: true, branches: BRANCHES, seminars: data });
  }

  if (req.method !== "POST") return json({ ok: false, error: "허용되지 않는 요청입니다." }, 405);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "잘못된 요청입니다." }, 400);
  }

  // 허니팟: 봇이 채우는 숨김 필드
  if (body?.website) return json({ ok: true, saved: 0, duplicates: 0 });

  const seminarId = typeof body?.seminar_id === "string" ? body.seminar_id : "";
  const branch = typeof body?.branch === "string" ? body.branch : "";
  const fc = cleanName(body?.fc_name);
  const rawCustomers: unknown[] = Array.isArray(body?.customers) ? body.customers : [];

  if (!/^[0-9a-f-]{36}$/i.test(seminarId)) return json({ ok: false, error: "세미나 일정을 선택해 주세요." }, 400);
  if (!BRANCHES.includes(branch)) return json({ ok: false, error: "지점을 1개 선택해 주세요." }, 400);
  if (!fc) return json({ ok: false, error: "FC 이름을 올바르게 입력해 주세요." }, 400);
  if (rawCustomers.length < 1 || rawCustomers.length > 10) {
    return json({ ok: false, error: "참석 고객은 1~10명까지 입력할 수 있습니다." }, 400);
  }
  const customers: string[] = [];
  for (const c of rawCustomers) {
    const n = cleanName(c);
    if (!n) return json({ ok: false, error: "고객 이름은 한글/영문/숫자 30자 이내로 입력해 주세요." }, 400);
    if (!customers.includes(n)) customers.push(n);
  }

  const { data: sem, error: semErr } = await db
    .from("seminars")
    .select("id")
    .eq("id", seminarId)
    .eq("is_open", true)
    .gt("starts_at", new Date().toISOString())
    .maybeSingle();
  if (semErr || !sem) return json({ ok: false, error: "신청할 수 없는 세미나입니다. 일정을 다시 선택해 주세요." }, 400);

  const hash = await ipHash(req);
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { count } = await db
    .from("seminar_applications")
    .select("id", { count: "exact", head: true })
    .eq("ip_hash", hash)
    .gte("created_at", since);
  if ((count ?? 0) + customers.length > 30) {
    return json({ ok: false, error: "짧은 시간에 너무 많이 신청했습니다. 잠시 후 다시 시도해 주세요." }, 429);
  }

  const submissionId = crypto.randomUUID();
  const rows = customers.map((customer_name) => ({
    submission_id: submissionId,
    seminar_id: seminarId,
    branch,
    fc_name: fc,
    customer_name,
    ip_hash: hash,
  }));
  const { data: saved, error: insErr } = await db
    .from("seminar_applications")
    .upsert(rows, { onConflict: "seminar_id,branch,fc_name,customer_name", ignoreDuplicates: true })
    .select("id");
  if (insErr) return json({ ok: false, error: "저장 중 오류가 발생했습니다. 다시 시도해 주세요." }, 500);

  const n = saved?.length ?? 0;
  return json({ ok: true, saved: n, duplicates: customers.length - n });
});
