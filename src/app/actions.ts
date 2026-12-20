"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP_IN_WINDOW = 5;
const ipHits = new Map<string, number[]>();

function isIpRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (ipHits.get(ip) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (recent.length >= MAX_PER_IP_IN_WINDOW) {
    ipHits.set(ip, recent);
    return true;
  }
  recent.push(now);
  ipHits.set(ip, recent);
  if (ipHits.size > 1000) {
    for (const [key, timestamps] of ipHits) {
      if (timestamps.every((ts) => now - ts >= RATE_WINDOW_MS)) {
        ipHits.delete(key);
      }
    }
  }
  return false;
}

export async function submitContact(formData: FormData) {
  const honeypot = String(formData.get("company") ?? "");
  const senderName = String(formData.get("name") ?? "").trim();
  const senderEmail = String(formData.get("email") ?? "").trim().toLowerCase();
  const message = String(formData.get("message") ?? "").trim();
  const validEmail =
    senderEmail.length >= 5 &&
    senderEmail.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail);

  if (
    honeypot ||
    senderName.length < 2 ||
    senderName.length > 120 ||
    !validEmail ||
    message.length < 10 ||
    message.length > 5000
  ) {
    redirect("/?contact=invalid#contact");
  }

  const hdrs = await headers();
  const forwarded = hdrs.get("x-forwarded-for")?.split(",")[0]?.trim();
  const clientIp = forwarded || hdrs.get("x-real-ip")?.trim() || "unknown";
  if (isIpRateLimited(clientIp)) {
    redirect("/?contact=invalid#contact");
  }

  const supabase = createSupabaseAdminClient();
  if (!supabase) redirect("/?contact=offline#contact");

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const [recentByEmail, recentGlobal] = await Promise.all([
    supabase
      .from("contact_messages")
      .select("id", { count: "exact", head: true })
      .eq("sender_email", senderEmail)
      .gte("created_at", oneHourAgo),
    supabase
      .from("contact_messages")
      .select("id", { count: "exact", head: true })
      .gte("created_at", oneHourAgo),
  ]);

  if ((recentByEmail.count ?? 0) >= 3 || (recentGlobal.count ?? 0) >= 25) {
    redirect("/?contact=invalid#contact");
  }

  const { error } = await supabase.from("contact_messages").insert({
    sender_name: senderName,
    sender_email: senderEmail,
    subject: "Portfolio enquiry",
    message,
  });

  redirect(error ? "/?contact=offline#contact" : "/?contact=sent#contact");
}
