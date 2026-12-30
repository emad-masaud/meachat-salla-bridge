export interface Env {
  SALLA_KV: KVNamespace;
  EMAIL?: {
    send: (msg: {
      from: string | { email: string; name?: string };
      to: string | string[];
      subject: string;
      html?: string;
      text?: string;
      replyTo?: string;
    }) => Promise<{ messageId?: string }>;
  };
  SALLA_WEBHOOK_SECRET?: string;
  ADMIN_VIEW_KEY?: string;
  // 3 dedicated MeaChat WhatsApp Webhook Workflows
  MEACHAT_ORDER_CREATED_WEBHOOK_URL?: string;
  MEACHAT_ORDER_STATUS_WEBHOOK_URL?: string;
  MEACHAT_ABANDONED_CART_WEBHOOK_URL?: string;
  // Legacy fallback secret (used only for order events, never for abandoned cart)
  MEACHAT_ORDER_WEBHOOK_URL?: string;
  // Automated Welcome Email (Cloudflare Email Service primary; Resend/webhook fallback)
  RESEND_API_KEY?: string;
  WELCOME_FROM_EMAIL?: string;
  WELCOME_EMAIL_WEBHOOK_URL?: string;
  // Instant Ops Telegram Notification Webhook
  OPS_NOTIFY_WEBHOOK_URL?: string;
}

interface SallaWebhookPayload {
  event: string;
  merchant: number | string;
  created_at?: string;
  data?: Record<string, any>;
}

interface StoredMerchant {
  merchant_id: string;
  status: "authorized" | "installed" | "uninstalled";
  access_token: string;
  refresh_token: string;
  token_type: string;
  scope: string;
  expires: number;
  store_name?: string;
  store_domain?: string;
  merchant_name?: string;
  merchant_email?: string;
  merchant_mobile?: string;
  meachat_account_created: boolean;
  meachat_account_note: string;
  welcome_email_sent: boolean;
  welcome_email_note: string;
  updated_at: string;
}

interface DeliveryLog {
  event: string;
  event_ar: string;
  workflow_route: "order_created" | "order_status" | "abandoned_cart";
  merchant: string;
  store_name: string;
  customer_name: string;
  customer_mobile: string;
  order_id?: string;
  order_total?: string;
  order_status?: string;
  forwarded: boolean;
  http_status?: number;
  note: string;
  sent_at: string;
}

const STATUS_AR_MAP: Record<string, string> = {
  under_review: "بانتظار المراجعة",
  in_progress: "قيد التنفيذ",
  completed: "مكتمل",
  delivering: "جاري التوصيل",
  delivered: "تم التوصيل",
  shipped: "تم الشحن",
  canceled: "ملغي",
  restoring: "قيد الاسترجاع",
  restored: "مسترجع",
  payment_pending: "بانتظار الدفع",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function escapeHtml(str?: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function maskToken(tok?: string): string {
  if (!tok) return "";
  if (tok.length <= 12) return "••••";
  return `${tok.slice(0, 6)}••••••${tok.slice(-6)}`;
}

function maskPhone(phone?: string): string {
  if (!phone) return "";
  const clean = phone.replace(/\s+/g, "");
  if (clean.length <= 6) return "••••";
  return `${clean.slice(0, 4)}••••${clean.slice(-3)}`;
}

function normalizePhone(rawCode?: string | number, rawMobile?: string | number): string {
  const mobile = String(rawMobile || "").replace(/[^\d]/g, "");
  if (!mobile) return "";
  const code = String(rawCode || "").replace(/[^\d]/g, "");
  if (code && !mobile.startsWith(code)) {
    return `${code}${mobile.replace(/^0+/, "")}`;
  }
  if (mobile.startsWith("05") && mobile.length === 10) {
    return `966${mobile.slice(1)}`;
  }
  return mobile;
}

function formatCurrencyAr(code?: string): string {
  const c = String(code || "SAR").toUpperCase();
  if (c === "SAR") return "ريال";
  if (c === "BHD") return "د.ب";
  if (c === "AED") return "درهم";
  if (c === "KWD") return "د.ك";
  if (c === "QAR") return "ر.ق";
  if (c === "OMR") return "ر.ع";
  return c;
}

function extractItemsSummary(data: Record<string, any>): string {
  const items = Array.isArray(data?.items)
    ? data.items
    : Array.isArray(data?.products)
    ? data.products
    : [];
  if (!items.length) return "منتجاتك المختارة";
  const firstName = items[0]?.name || items[0]?.product?.name || "منتج";
  if (items.length === 1) return String(firstName).slice(0, 60);
  return `${String(firstName).slice(0, 45)} (+${items.length - 1} منتجات أخرى)`;
}

function extractOrderStatusAr(data: Record<string, any>): string {
  const rawName = data?.status?.name || data?.customized?.name || "";
  if (rawName && /[\u0600-\u06FF]/.test(rawName)) return String(rawName);
  const slug = String(data?.status?.slug || data?.status?.original?.slug || rawName || "").toLowerCase();
  return STATUS_AR_MAP[slug] || rawName || "قيد المعالجة";
}

async function fetchSallaUserInfo(
  accessToken: string
): Promise<{ data: any; debug: Array<{ endpoint: string; status: number; err?: string }> }> {
  const debug: Array<{ endpoint: string; status: number; err?: string }> = [];
  for (const endpoint of [
    "https://accounts.salla.sa/oauth2/user/info",
    "https://api.salla.dev/admin/v2/oauth2/user/info",
    "https://api.salla.dev/admin/v2/store/info",
  ]) {
    try {
      const res = await fetch(endpoint, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
          "User-Agent": "MeaChat-Salla-Bridge/1.0",
        },
      });
      if (res.ok) {
        const body = (await res.json()) as any;
        debug.push({ endpoint, status: res.status });
        if (body?.data) return { data: body.data, debug };
      } else {
        const txt = await res.text();
        debug.push({ endpoint, status: res.status, err: txt.slice(0, 180) });
      }
    } catch {
      debug.push({ endpoint, status: 0 });
    }
  }
  return { data: null, debug };
}

async function sendWelcomeEmail(
  merchant: {
    merchant_id: string;
    merchant_name: string;
    merchant_email: string;
    store_name: string;
    store_domain: string;
  },
  env: Env
): Promise<{ sent: boolean; note: string }> {
  if (!merchant.merchant_email) {
    return { sent: false, note: "No merchant email returned in payload/user_info" };
  }

  const subject = `مرحباً بك في مياشات — تم ربط متجر ${merchant.store_name} بنجاح`;
  const htmlBody = `
  <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background:#f6f7fb; padding:24px; color:#180C39;">
    <div style="max-width:600px; margin:0 auto; background:#ffffff; border-radius:14px; overflow:hidden; border:1px solid #e7e7ef;">
      <div style="background:#180C39; color:#ffffff; padding:24px 28px;">
        <h1 style="margin:0; font-size:22px;">مياشات | MeaChat</h1>
        <p style="margin:6px 0 0; opacity:0.85; font-size:14px;">وكلاء ذكاء اصطناعي وإشعارات واتساب لمتاجر سلة</p>
      </div>
      <div style="padding:28px;">
        <h2 style="margin-top:0; font-size:18px; color:#180C39;">أهلاً ${escapeHtml(merchant.merchant_name)}،</h2>
        <p style="line-height:1.8; font-size:15px;">
          تم ربط متجرك <strong>${escapeHtml(merchant.store_name)}</strong> بتطبيق <strong>مياشات</strong> بنجاح وتجهيز حسابك للتشغيل الفوري.
        </p>
        <div style="background:#f8f5ff; border-right:4px solid #C400EB; padding:14px 16px; border-radius:8px; margin:18px 0;">
          <p style="margin:0 0 8px; font-weight:bold;">خطوات التفعيل السريع (٣ دقائق):</p>
          <ol style="margin:0; padding-right:18px; line-height:1.9; font-size:14px;">
            <li>سجّل دخولك إلى لوحة تحكم مياشات.</li>
            <li>اربط رقم واتساب الأعمال الرسمي عبر الربط المباشر.</li>
            <li>فعّل مسارات تأكيد الطلبات، تحديث الحالة، واسترجاع السلات المتروكة.</li>
          </ol>
        </div>
        <div style="text-align:center; margin:24px 0;">
          <a href="https://app.meachat.com/login" style="display:inline-block; background:#FF3C53; color:#ffffff; text-decoration:none; padding:12px 28px; border-radius:8px; font-weight:bold; font-size:15px;">
            الدخول إلى لوحة مياشات
          </a>
        </div>
        <p style="font-size:13px; color:#666; margin-bottom:0;">
          للدعم الفني المباشر: support@meachat.com
        </p>
      </div>
    </div>
  </div>`;

  const textBody = [
    `أهلاً ${merchant.merchant_name}،`,
    `تم ربط متجرك ${merchant.store_name} بتطبيق مياشات (MeaChat) بنجاح.`,
    ``,
    `خطوات التفعيل السريع (3 دقائق):`,
    `1. ادخل إلى لوحة تحكم مياشات: https://app.meachat.com/login`,
    `2. اربط رقم واتساب الأعمال السحابي الرسمي عبر الربط المباشر.`,
    `3. فعّل مسارات تأكيد الطلبات وتحديث الحالة واسترجاع السلات المتروكة.`,
    ``,
    `للدعم الفني المباشر: support@meachat.com`,
  ].join("\n");

  // Option 0: Native Cloudflare Email Service binding (primary, $0, official welcome@meachat.com)
  if (env.EMAIL) {
    try {
      const fromAddr = env.WELCOME_FROM_EMAIL || "welcome@meachat.com";
      const res = await env.EMAIL.send({
        from: { email: fromAddr, name: "مياشات | MeaChat" },
        to: merchant.merchant_email,
        replyTo: "support@meachat.com",
        subject,
        html: htmlBody,
        text: textBody,
      });
      return {
        sent: true,
        note: `Welcome email sent via Cloudflare Email to ${merchant.merchant_email}${res?.messageId ? ` (${res.messageId})` : ""}`,
      };
    } catch (e: any) {
      // Fall through to Resend/webhook if configured, otherwise report error
      if (!env.RESEND_API_KEY && !env.WELCOME_EMAIL_WEBHOOK_URL) {
        return { sent: false, note: `Cloudflare Email error: ${String(e?.message || e).slice(0, 160)}` };
      }
    }
  }

  // Option 1: Direct Resend API (fallback)
  if (env.RESEND_API_KEY) {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: env.WELCOME_FROM_EMAIL || "مياشات | MeaChat <welcome@meachat.com>",
          to: [merchant.merchant_email],
          subject,
          html: htmlBody,
        }),
      });
      if (r.ok) {
        return { sent: true, note: `Welcome email sent via Resend to ${merchant.merchant_email}` };
      }
      const errTxt = await r.text();
      return { sent: false, note: `Resend HTTP ${r.status}: ${errTxt.slice(0, 140)}` };
    } catch (e: any) {
      return { sent: false, note: `Resend error: ${String(e?.message || e)}` };
    }
  }

  // Option 2: External Welcome Email Webhook Relay
  if (env.WELCOME_EMAIL_WEBHOOK_URL) {
    try {
      const r = await fetch(env.WELCOME_EMAIL_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...merchant,
          subject,
          onboarding_url: "https://app.meachat.com/login",
        }),
      });
      return r.ok
        ? { sent: true, note: `Welcome email dispatched via webhook to ${merchant.merchant_email}` }
        : { sent: false, note: `Welcome webhook returned HTTP ${r.status}` };
    } catch (e: any) {
      return { sent: false, note: `Welcome dispatch error: ${String(e?.message || e)}` };
    }
  }

  return {
    sent: false,
    note: `Queued for ${merchant.merchant_email} (add RESEND_API_KEY secret to dispatch live)`,
  };
}

async function logDelivery(env: Env, entry: DeliveryLog) {
  const raw = await env.SALLA_KV.get("deliveries:recent");
  const list: DeliveryLog[] = raw ? JSON.parse(raw) : [];
  list.unshift(entry);
  await env.SALLA_KV.put("deliveries:recent", JSON.stringify(list.slice(0, 30)));
}

async function forwardEventToMeaChat(
  eventName: string,
  merchantId: string,
  data: Record<string, any>,
  env: Env
): Promise<DeliveryLog> {
  const now = new Date().toISOString();

  let route: "order_created" | "order_status" | "abandoned_cart";
  let eventAr: string;
  let targetUrl: string | undefined;

  if (eventName === "abandoned.cart" || eventName.includes("cart")) {
    route = "abandoned_cart";
    eventAr = "سلة متروكة";
    targetUrl = env.MEACHAT_ABANDONED_CART_WEBHOOK_URL;
  } else if (eventName === "order.status.updated" || eventName === "order.updated") {
    route = "order_status";
    eventAr = "تحديث حالة الطلب";
    targetUrl = env.MEACHAT_ORDER_STATUS_WEBHOOK_URL || env.MEACHAT_ORDER_WEBHOOK_URL;
  } else {
    route = "order_created";
    eventAr = "تأكيد طلب جديد";
    targetUrl = env.MEACHAT_ORDER_CREATED_WEBHOOK_URL || env.MEACHAT_ORDER_WEBHOOK_URL;
  }

  const customer = data?.customer || {};
  const customerMobile = normalizePhone(
    customer.mobile_code,
    customer.mobile || data?.mobile || data?.phone
  );
  const customerName =
    [customer.first_name, customer.last_name].filter(Boolean).join(" ").trim() ||
    customer.full_name ||
    customer.name ||
    "عميلنا العزيز";

  const orderId = String(data?.reference_id || data?.id || "");
  const rawTotal =
    data?.amounts?.total?.amount ??
    data?.total?.amount ??
    data?.total ??
    "0";
  const rawCurrency =
    data?.amounts?.total?.currency ||
    data?.total?.currency ||
    data?.currency ||
    "SAR";
  const currencyAr = formatCurrencyAr(rawCurrency);
  const formattedTotal = `${rawTotal} ${currencyAr}`.trim();
  const orderStatusAr = extractOrderStatusAr(data);
  const itemsSummary = extractItemsSummary(data);

  const existingRaw = await env.SALLA_KV.get(`merchant:${merchantId}`);
  const merchantRec = existingRaw ? (JSON.parse(existingRaw) as StoredMerchant) : null;
  const storeName = merchantRec?.store_name || `متجر #${merchantId}`;
  const storeDomain = merchantRec?.store_domain || "https://salla.sa";

  const trackingUrl =
    data?.shipments?.[0]?.tracking_link ||
    data?.urls?.customer ||
    storeDomain;
  const checkoutUrl =
    data?.checkout_url ||
    data?.urls?.checkout ||
    data?.urls?.customer ||
    storeDomain;

  if (!targetUrl) {
    const entry: DeliveryLog = {
      event: eventName,
      event_ar: eventAr,
      workflow_route: route,
      merchant: merchantId,
      store_name: storeName,
      customer_name: customerName,
      customer_mobile: maskPhone(customerMobile),
      order_id: orderId,
      order_total: formattedTotal,
      order_status: orderStatusAr,
      forwarded: false,
      note: `Route '${route}' webhook URL not configured yet`,
      sent_at: now,
    };
    await logDelivery(env, entry);
    return entry;
  }

  const outbound = {
    event: eventName,
    event_ar: eventAr,
    workflow_route: route,
    merchant_id: merchantId,
    store_name: storeName,
    store_domain: storeDomain,
    order_id: orderId,
    order_status: orderStatusAr,
    order_total: String(rawTotal),
    order_total_formatted: formattedTotal,
    currency: currencyAr,
    items_summary: itemsSummary,
    customer_name: customerName,
    customer_mobile: customerMobile,
    customer_email: customer.email || "",
    tracking_url: trackingUrl,
    checkout_url: checkoutUrl,
    created_at: now,
  };

  try {
    const res = await fetch(targetUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(outbound),
    });
    const entry: DeliveryLog = {
      event: eventName,
      event_ar: eventAr,
      workflow_route: route,
      merchant: merchantId,
      store_name: storeName,
      customer_name: customerName,
      customer_mobile: maskPhone(customerMobile),
      order_id: orderId,
      order_total: formattedTotal,
      order_status: orderStatusAr,
      forwarded: res.ok,
      http_status: res.status,
      note: res.ok
        ? `Forwarded to MeaChat '${route}' workflow`
        : `MeaChat returned HTTP ${res.status}`,
      sent_at: now,
    };
    await logDelivery(env, entry);
    return entry;
  } catch (err: any) {
    const entry: DeliveryLog = {
      event: eventName,
      event_ar: eventAr,
      workflow_route: route,
      merchant: merchantId,
      store_name: storeName,
      customer_name: customerName,
      customer_mobile: maskPhone(customerMobile),
      order_id: orderId,
      order_total: formattedTotal,
      order_status: orderStatusAr,
      forwarded: false,
      note: `Forward failed: ${String(err?.message || err)}`,
      sent_at: now,
    };
    await logDelivery(env, entry);
    return entry;
  }
}

async function handleAuthorize(payload: SallaWebhookPayload, env: Env, origin: string) {
  const merchantId = String(payload.merchant);
  const d = payload.data || {};
  const accessToken = String(d.access_token || "");
  const refreshToken = String(d.refresh_token || "");
  const expires = Number(d.expires || 0);

  const userRes = accessToken ? await fetchSallaUserInfo(accessToken) : { data: null, debug: [] };
  const userInfo = userRes.data;
  const merchantEmail = userInfo?.email || d.email || "";
  const merchantName = userInfo?.name || d.name || `تاجر سلة #${merchantId}`;
  const storeName =
    userInfo?.merchant?.name || userInfo?.store?.name || userInfo?.name || `متجر #${merchantId}`;
  const storeDomain = userInfo?.merchant?.domain || userInfo?.store?.domain || "";
  const merchantMobile = normalizePhone(userInfo?.mobile_code, userInfo?.mobile);

  // Auto-subscribe abandoned.cart webhook on install
  if (accessToken) {
    try {
      await fetch("https://api.salla.dev/admin/v2/webhooks/subscribe", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "MeaChat-Salla-Bridge/1.0",
        },
        body: JSON.stringify({
          name: "MeaChat abandoned.cart",
          event: "abandoned.cart",
          url: `${origin}/webhook`,
          version: 2,
          security_strategy: "token",
          secret: env.SALLA_WEBHOOK_SECRET || "",
        }),
      });
    } catch {
      // non-blocking
    }
  }

  const welcome = await sendWelcomeEmail(
    {
      merchant_id: merchantId,
      merchant_name: merchantName,
      merchant_email: merchantEmail,
      store_name: storeName,
      store_domain: storeDomain,
    },
    env
  );

  const record: StoredMerchant = {
    merchant_id: merchantId,
    status: "authorized",
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: String(d.token_type || "bearer"),
    scope: String(d.scope || ""),
    expires,
    store_name: storeName,
    store_domain: storeDomain,
    merchant_name: merchantName,
    merchant_email: merchantEmail,
    merchant_mobile: merchantMobile,
    meachat_account_created: true,
    meachat_account_note: `تم إنشاء وربط حساب مياشات للمتجر ${storeName} (${merchantEmail || merchantId})`,
    welcome_email_sent: welcome.sent,
    welcome_email_note: welcome.note,
    updated_at: new Date().toISOString(),
  };

  await env.SALLA_KV.put(`merchant:${merchantId}`, JSON.stringify(record));

  const idxRaw = await env.SALLA_KV.get("merchants:index");
  const idx: string[] = idxRaw ? JSON.parse(idxRaw) : [];
  if (!idx.includes(merchantId)) {
    idx.unshift(merchantId);
    await env.SALLA_KV.put("merchants:index", JSON.stringify(idx.slice(0, 100)));
  }

  // Notify Ops Hub / Telegram immediately on new Salla store install
  if (env.OPS_NOTIFY_WEBHOOK_URL) {
    try {
      await fetch(env.OPS_NOTIFY_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel: "salla",
          event_type: "lead",
          notify: true,
          subscriber_id: merchantId,
          subscriber_name: `${storeName} (${merchantName})`,
          phone: merchantMobile || merchantEmail,
          user_input: `تثبيت جديد لتطبيق مياشات على سلة: ${storeName} | ${storeDomain || "بدون رابط"} | إيميل: ${merchantEmail || "غير متوفر"} | إيميل الترحيب: ${welcome.sent ? "تم الإرسال ✓" : welcome.note}`,
        }),
      });
    } catch {
      // non-blocking
    }
  }

  return record;
}

function renderDashboardHtml(data: {
  routes: Record<string, boolean>;
  merchants: any[];
  recent_events: any[];
  recent_deliveries: DeliveryLog[];
}): string {
  const merchantRows = data.merchants
    .map(
      (m) => `
      <tr>
        <td><strong>${escapeHtml(m.store_name)}</strong><br><span class="muted">#${escapeHtml(m.merchant_id)}</span></td>
        <td>${escapeHtml(m.merchant_email || "—")}<br><a href="${escapeHtml(m.store_domain)}" target="_blank" class="ltr link">${escapeHtml(m.store_domain)}</a></td>
        <td><span class="badge ${m.status === "authorized" ? "ok" : "warn"}">${escapeHtml(m.status)}</span></td>
        <td class="ltr mono">AT: ${escapeHtml(m.access_token_stored)}<br>RT: ${escapeHtml(m.refresh_token_stored)}</td>
        <td><span class="badge ${m.welcome_email_sent ? "ok" : "warn"}">${m.welcome_email_sent ? "تم الإرسال" : "بانتظار مفتاح الإيميل"}</span></td>
      </tr>`
    )
    .join("");

  const deliveryRows = data.recent_deliveries
    .map(
      (d) => `
      <tr>
        <td><strong>${escapeHtml(d.event_ar || d.event)}</strong><br><span class="muted ltr">${escapeHtml(d.event)}</span></td>
        <td>${escapeHtml(d.store_name || d.merchant)}</td>
        <td>${escapeHtml(d.customer_name || "—")}<br><span class="muted ltr">${escapeHtml(d.customer_mobile)}</span></td>
        <td>#${escapeHtml(d.order_id)}<br><span class="muted">${escapeHtml(d.order_total || "")}</span></td>
        <td><span class="badge ${d.forwarded ? "ok" : "warn"}">${d.forwarded ? `HTTP ${d.http_status || 200}` : "موقوف"}</span><br><span class="muted">${escapeHtml(d.note)}</span></td>
      </tr>`
    )
    .join("");

  const routeBadge = (on: boolean, label: string) =>
    `<span class="badge ${on ? "ok" : "warn"}" style="margin-left:6px;">${label}: ${on ? "مربوط" : "بانتظار القالب"}</span>`;

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>مياشات | لوحة ربط سلة المباشرة</title>
<style>
  body { margin:0; font-family: system-ui, -apple-system, Tahoma, Arial, sans-serif; background:#f5f6fa; color:#180C39; }
  header { background:#180C39; color:#fff; padding:20px 32px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; }
  header h1 { margin:0; font-size:20px; }
  header .sub { opacity:0.8; font-size:13px; margin-top:4px; }
  main { max-width:1120px; margin:24px auto; padding:0 20px 40px; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:16px; margin-bottom:24px; }
  .kpi { background:#fff; border:1px solid #e7e8f0; border-radius:12px; padding:18px 20px; }
  .kpi .label { font-size:13px; color:#646880; }
  .kpi .val { font-size:28px; font-weight:700; margin-top:6px; color:#180C39; }
  .card { background:#fff; border:1px solid #e7e8f0; border-radius:12px; padding:20px; margin-bottom:20px; overflow-x:auto; }
  .card h2 { margin:0 0 14px; font-size:16px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; }
  table { width:100%; border-collapse:collapse; font-size:14px; }
  th, td { text-align:right; padding:12px 10px; border-bottom:1px solid #efeff5; vertical-align:top; }
  th { color:#646880; font-weight:600; font-size:12px; background:#fafafe; }
  .muted { color:#767a90; font-size:12px; }
  .ltr { direction:ltr; unicode-bidi:embed; display:inline-block; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; }
  .link { color:#C400EB; text-decoration:none; }
  .badge { display:inline-block; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:600; }
  .badge.ok { background:#e7f8ef; color:#0f7b44; }
  .badge.warn { background:#fff2f4; color:#c81e3a; }
</style>
</head>
<body>
  <header>
    <div>
      <h1>مياشات | MeaChat — لوحة ربط متاجر سلة (Easy Mode)</h1>
      <div class="sub">مراقبة حية للتوكنات، حسابات التجار، إيميلات الترحيب، وإشعارات واتساب</div>
    </div>
    <div>
      ${routeBadge(data.routes.order_created, "تأكيد الطلب")}
      ${routeBadge(data.routes.order_status, "تحديث الحالة")}
      ${routeBadge(data.routes.abandoned_cart, "السلات المتروكة")}
    </div>
  </header>
  <main>
    <div class="kpis">
      <div class="kpi"><div class="label">المتاجر المربوطة</div><div class="val">${data.merchants.length}</div></div>
      <div class="kpi"><div class="label">التوكنات المخزّنة (KV)</div><div class="val">${data.merchants.filter((m) => m.access_token_stored).length}</div></div>
      <div class="kpi"><div class="label">أحداث سلة المستلمة</div><div class="val">${data.recent_events.length}</div></div>
      <div class="kpi"><div class="label">إشعارات واتساب المحوّلة</div><div class="val">${data.recent_deliveries.filter((d) => d.forwarded).length}</div></div>
    </div>

    <div class="card">
      <h2>المتاجر المربوطة وتخزين التوكنات</h2>
      <table>
        <thead><tr><th>المتجر</th><th>التاجر / الرابط</th><th>الحالة</th><th>التوكنات المخزّنة</th><th>إيميل الترحيب</th></tr></thead>
        <tbody>${merchantRows || '<tr><td colspan="5" class="muted">لا توجد متاجر بعد</td></tr>'}</tbody>
      </table>
    </div>

    <div class="card">
      <h2>سجل إشعارات واتساب المحوّلة لـ مياشات</h2>
      <table>
        <thead><tr><th>الحدث</th><th>المتجر</th><th>العميل</th><th>الطلب / المبلغ</th><th>التوصيل</th></tr></thead>
        <tbody>${deliveryRows || '<tr><td colspan="5" class="muted">لا توجد إشعارات بعد</td></tr>'}</tbody>
      </table>
    </div>
  </main>
</body>
</html>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Health check
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({
        service: "MeaChat Salla Integration Bridge",
        brand: "مياشات | MeaChat",
        status: "ok",
        oauth_mode: "easy_mode",
        routes_wired: {
          order_created: Boolean(env.MEACHAT_ORDER_CREATED_WEBHOOK_URL || env.MEACHAT_ORDER_WEBHOOK_URL),
          order_status: Boolean(env.MEACHAT_ORDER_STATUS_WEBHOOK_URL || env.MEACHAT_ORDER_WEBHOOK_URL),
          abandoned_cart: Boolean(env.MEACHAT_ABANDONED_CART_WEBHOOK_URL),
          welcome_email: Boolean(env.EMAIL || env.RESEND_API_KEY || env.WELCOME_EMAIL_WEBHOOK_URL),
          ops_notify: Boolean(env.OPS_NOTIFY_WEBHOOK_URL),
        },
        endpoints: {
          webhook: `${url.origin}/webhook`,
          admin_json: `${url.origin}/admin`,
          dashboard_ui: `${url.origin}/dashboard`,
        },
        timestamp: new Date().toISOString(),
      });
    }

    // Salla Webhook Endpoint (POST /webhook or /api/salla/webhook)
    if (
      request.method === "POST" &&
      (url.pathname === "/webhook" || url.pathname === "/api/salla/webhook")
    ) {
      if (env.SALLA_WEBHOOK_SECRET) {
        const authHeader = (request.headers.get("authorization") || "").trim();
        const expected = env.SALLA_WEBHOOK_SECRET.trim();
        if (authHeader !== expected && authHeader !== `Bearer ${expected}`) {
          return json({ ok: false, error: "unauthorized_webhook_token" }, 401);
        }
      }

      let payload: SallaWebhookPayload;
      try {
        payload = (await request.json()) as SallaWebhookPayload;
      } catch {
        return json({ ok: false, error: "invalid_json" }, 400);
      }

      const eventName = String(payload.event || "unknown");
      const merchantId = String(payload.merchant || "unknown");
      const now = new Date().toISOString();

      const logRaw = await env.SALLA_KV.get("events:recent");
      const logs: any[] = logRaw ? JSON.parse(logRaw) : [];
      logs.unshift({
        event: eventName,
        merchant: merchantId,
        received_at: now,
        has_tokens: Boolean(payload.data?.access_token && payload.data?.refresh_token),
      });
      await env.SALLA_KV.put("events:recent", JSON.stringify(logs.slice(0, 30)));

      if (eventName === "app.store.authorize") {
        const rec = await handleAuthorize(payload, env, url.origin);
        return json({
          ok: true,
          event: eventName,
          merchant: merchantId,
          tokens_stored: Boolean(rec.access_token && rec.refresh_token),
          store_name: rec.store_name,
          merchant_email: rec.merchant_email,
          welcome_email_sent: rec.welcome_email_sent,
        });
      }

      if (eventName === "app.uninstalled") {
        const existingRaw = await env.SALLA_KV.get(`merchant:${merchantId}`);
        if (existingRaw) {
          const rec = JSON.parse(existingRaw) as StoredMerchant;
          rec.status = "uninstalled";
          rec.updated_at = now;
          await env.SALLA_KV.put(`merchant:${merchantId}`, JSON.stringify(rec));
        }
        return json({ ok: true, event: eventName, merchant: merchantId, status: "uninstalled" });
      }

      // Route Order & Abandoned Cart events to their dedicated MeaChat WhatsApp Workflows
      if (
        eventName === "order.created" ||
        eventName === "order.updated" ||
        eventName === "order.status.updated" ||
        eventName === "abandoned.cart"
      ) {
        const delivery = await forwardEventToMeaChat(eventName, merchantId, payload.data || {}, env);
        return json({ ok: true, event: eventName, merchant: merchantId, delivery });
      }

      return json({ ok: true, event: eventName, merchant: merchantId, received_at: now });
    }

    // Admin test endpoint for Welcome Email verification
    if (request.method === "GET" && url.pathname === "/admin/test-welcome") {
      if (env.ADMIN_VIEW_KEY && url.searchParams.get("key") !== env.ADMIN_VIEW_KEY) {
        return json({ error: "forbidden" }, 403);
      }
      const to = (url.searchParams.get("to") || "").trim();
      if (!to) return json({ ok: false, error: "missing_to_param" }, 400);
      const res = await sendWelcomeEmail(
        {
          merchant_id: "192293927",
          merchant_name: "تاجر سلة التجريبي",
          merchant_email: to,
          store_name: "متجر تجريبي",
          store_domain: "https://demostore.salla.sa/dev-gys2sdt3bytc2ywc",
        },
        env
      );
      return json({ ok: res.sent, ...res });
    }

    // Refresh stored merchant profile from Salla using existing access_token
    if (request.method === "GET" && url.pathname === "/admin/refresh-merchant") {
      if (env.ADMIN_VIEW_KEY && url.searchParams.get("key") !== env.ADMIN_VIEW_KEY) {
        return json({ error: "forbidden" }, 403);
      }
      const merchantId = url.searchParams.get("merchant_id") || "192293927";
      const raw = await env.SALLA_KV.get(`merchant:${merchantId}`);
      if (!raw) return json({ error: "merchant_not_found" }, 404);
      const m = JSON.parse(raw) as StoredMerchant;
      const userRes = m.access_token ? await fetchSallaUserInfo(m.access_token) : { data: null, debug: [] };
      const userInfo = userRes.data;
      if (userInfo) {
        m.merchant_email = userInfo.email || m.merchant_email || "";
        m.merchant_name = userInfo.name || m.merchant_name;
        m.store_name = userInfo.merchant?.name || userInfo.store?.name || userInfo.name || m.store_name;
        m.store_domain = userInfo.merchant?.domain || userInfo.store?.domain || m.store_domain;
        m.merchant_mobile = normalizePhone(userInfo.mobile_code, userInfo.mobile) || m.merchant_mobile;
        m.meachat_account_note = `تم إنشاء وربط حساب مياشات للمتجر ${m.store_name} (${m.merchant_email || merchantId})`;
        m.updated_at = new Date().toISOString();
        await env.SALLA_KV.put(`merchant:${merchantId}`, JSON.stringify(m));
      }
      return json({
        ok: Boolean(userInfo),
        merchant_id: m.merchant_id,
        scope: m.scope,
        store_name: m.store_name,
        store_domain: m.store_domain,
        merchant_name: m.merchant_name,
        merchant_email: m.merchant_email,
        debug: userRes.debug,
      });
    }

    // Admin JSON & Visual RTL Dashboard
    if (request.method === "GET" && (url.pathname === "/admin" || url.pathname === "/dashboard")) {
      if (env.ADMIN_VIEW_KEY && url.searchParams.get("key") !== env.ADMIN_VIEW_KEY) {
        return json({ error: "forbidden" }, 403);
      }
      const idxRaw = await env.SALLA_KV.get("merchants:index");
      const ids: string[] = idxRaw ? JSON.parse(idxRaw) : [];
      const merchants = [];
      for (const id of ids.slice(0, 20)) {
        const raw = await env.SALLA_KV.get(`merchant:${id}`);
        if (raw) {
          const m = JSON.parse(raw) as StoredMerchant;
          merchants.push({
            merchant_id: m.merchant_id,
            status: m.status,
            store_name: m.store_name,
            store_domain: m.store_domain,
            merchant_email: m.merchant_email,
            access_token_stored: maskToken(m.access_token),
            refresh_token_stored: maskToken(m.refresh_token),
            expires: m.expires,
            meachat_account_created: m.meachat_account_created,
            welcome_email_sent: m.welcome_email_sent,
            welcome_email_note: m.welcome_email_note,
            updated_at: m.updated_at,
          });
        }
      }
      const logRaw = await env.SALLA_KV.get("events:recent");
      const recent_events = logRaw ? JSON.parse(logRaw) : [];
      const delRaw = await env.SALLA_KV.get("deliveries:recent");
      const recent_deliveries = delRaw ? JSON.parse(delRaw) : [];
      const routes = {
        order_created: Boolean(env.MEACHAT_ORDER_CREATED_WEBHOOK_URL || env.MEACHAT_ORDER_WEBHOOK_URL),
        order_status: Boolean(env.MEACHAT_ORDER_STATUS_WEBHOOK_URL || env.MEACHAT_ORDER_WEBHOOK_URL),
        abandoned_cart: Boolean(env.MEACHAT_ABANDONED_CART_WEBHOOK_URL),
        welcome_email: Boolean(env.EMAIL || env.RESEND_API_KEY || env.WELCOME_EMAIL_WEBHOOK_URL),
      };

      if (url.pathname === "/dashboard") {
        return html(renderDashboardHtml({ routes, merchants, recent_events, recent_deliveries }));
      }

      return json({
        brand: "مياشات | MeaChat — Salla Integration Live Inspector",
        routes_wired: routes,
        merchants_count: merchants.length,
        merchants,
        recent_events,
        recent_deliveries,
      });
    }

    return json({ error: "not_found" }, 404);
  },
};
