"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

function text(formData: FormData, key: string) {
  return String(formData.get(key) ?? "").trim();
}

function integer(formData: FormData, key: string, fallback = 0) {
  const value = Number.parseInt(text(formData, key), 10);
  return Number.isFinite(value) ? value : fallback;
}

function checkbox(formData: FormData, key: string) {
  return formData.get(key) === "on";
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

const ALLOWED_IMAGE_MIMES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

function hasValidImageSignature(bytes: Uint8Array, mime: string): boolean {
  if (bytes.length < 12) return false;
  switch (mime) {
    case "image/jpeg":
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png":
      return (
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47
      );
    case "image/webp":
      return (
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
      );
    case "image/avif":
      return (
        bytes[4] === 0x66 &&
        bytes[5] === 0x74 &&
        bytes[6] === 0x79 &&
        bytes[7] === 0x70
      );
    default:
      return false;
  }
}

function safeUrl(value: string): string | null {
  if (!value) return null;
  if (value.startsWith("/") || value.startsWith("#")) return value;
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol === "https:" ||
      parsed.protocol === "http:" ||
      parsed.protocol === "mailto:"
    ) {
      return value;
    }
  } catch {
    // Reject malformed URLs.
  }
  return null;
}

async function uploadMedia(
  file: File | null,
  folder: "profile" | "projects" | "services",
) {
  if (!file || file.size === 0) return null;
  const extension = ALLOWED_IMAGE_MIMES[file.type];
  if (!extension || file.size > 8 * 1024 * 1024) {
    throw new Error("Only JPEG, PNG, WebP, or AVIF images under 8 MB are allowed.");
  }

  const buffer = await file.arrayBuffer();
  if (!hasValidImageSignature(new Uint8Array(buffer), file.type)) {
    throw new Error("Uploaded file contents do not match the declared image format.");
  }

  const { supabase } = await requireAdmin();
  const path = `${folder}/${Date.now()}-${crypto.randomUUID()}.${extension}`;

  const { error } = await supabase.storage
    .from("portfolio-media")
    .upload(path, buffer, { contentType: file.type, upsert: false });

  if (error) throw error;

  return supabase.storage.from("portfolio-media").getPublicUrl(path).data.publicUrl;
}

export async function login(formData: FormData) {
  const email = text(formData, "email");
  const password = text(formData, "password");
  const supabase = await createSupabaseServerClient();

  if (!supabase) redirect("/admin/login?error=configuration");

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) redirect("/admin/login?error=credentials");

  redirect("/admin");
}

export async function logout() {
  const supabase = await createSupabaseServerClient();
  if (supabase) await supabase.auth.signOut();
  redirect("/admin/login");
}

export async function saveProfile(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  const uploadedAvatar = await uploadMedia(
    formData.get("avatar") as File | null,
    "profile",
  );
  const payload = {
    full_name: text(formData, "full_name"),
    tagline: text(formData, "tagline") || null,
    bio: text(formData, "bio") || null,
    avatar_url: uploadedAvatar || safeUrl(text(formData, "existing_avatar")),
    email: text(formData, "email") || null,
    phone: text(formData, "phone") || null,
    location: text(formData, "location") || null,
    resume_url: safeUrl(text(formData, "resume_url")),
    hero_label: text(formData, "hero_label") || null,
    hero_display_title: text(formData, "hero_display_title") || null,
    hero_accent_title: text(formData, "hero_accent_title") || null,
    hero_roles: text(formData, "hero_roles")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    hero_primary_cta_text: text(formData, "hero_primary_cta_text") || null,
    hero_primary_cta_url: safeUrl(text(formData, "hero_primary_cta_url")),
    hero_secondary_cta_text: text(formData, "hero_secondary_cta_text") || null,
    hero_secondary_cta_url: safeUrl(text(formData, "hero_secondary_cta_url")),
    status_text: text(formData, "status_text") || null,
  };

  const { error } = id
    ? await supabase.from("profile").update(payload).eq("id", id)
    : await supabase.from("profile").insert(payload);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  revalidatePath("/admin");
}

export async function saveProject(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  const title = text(formData, "title");
  if (!title) return;

  const uploadedThumbnail = await uploadMedia(
    formData.get("thumbnail") as File | null,
    "projects",
  );
  const payload = {
    title,
    slug: text(formData, "slug") || slugify(title),
    category: text(formData, "category") || null,
    description: text(formData, "description") || null,
    tech_stack: text(formData, "tech_stack")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    thumbnail_url:
      uploadedThumbnail || safeUrl(text(formData, "existing_thumbnail")),
    external_url: safeUrl(text(formData, "external_url")),
    live_url: safeUrl(text(formData, "live_url")),
    github_url: safeUrl(text(formData, "github_url")),
    icon_text: text(formData, "icon_text") || "WEB",
    featured: checkbox(formData, "featured"),
    sort_order: integer(formData, "sort_order"),
    is_active: checkbox(formData, "is_active"),
    thumbnail_fit: text(formData, "thumbnail_fit") === "contain" ? "contain" : "cover",
    thumbnail_position: text(formData, "thumbnail_position") || "center center",
  };

  const { error } = id
    ? await supabase.from("projects").update(payload).eq("id", id)
    : await supabase.from("projects").insert(payload);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  revalidatePath("/admin");
}

export async function deleteProject(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  if (id) {
    const { error } = await supabase.from("projects").delete().eq("id", id);
    if (error) throw new Error(error.message);
  }
  revalidatePath("/");
  revalidatePath("/admin");
}

export async function saveService(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  const uploadedThumbnail = await uploadMedia(
    formData.get("thumbnail") as File | null,
    "services",
  );
  const payload = {
    title: text(formData, "title"),
    description: text(formData, "description") || null,
    icon_text: text(formData, "icon_text") || null,
    badge_text: text(formData, "badge_text") || null,
    badge_style: text(formData, "badge_style") || null,
    cta_text: text(formData, "cta_text") || null,
    cta_url: safeUrl(text(formData, "cta_url")),
    sort_order: integer(formData, "sort_order"),
    is_active: checkbox(formData, "is_active"),
    thumbnail_url:
      uploadedThumbnail || safeUrl(text(formData, "existing_thumbnail")),
    thumbnail_fit: text(formData, "thumbnail_fit") === "contain" ? "contain" : "cover",
    thumbnail_position: text(formData, "thumbnail_position") || "center center",
  };

  const { error } = id
    ? await supabase.from("services").update(payload).eq("id", id)
    : await supabase.from("services").insert(payload);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  revalidatePath("/admin");
}

export async function deleteService(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  if (id) {
    const { error } = await supabase.from("services").delete().eq("id", id);
    if (error) throw new Error(error.message);
  }
  revalidatePath("/");
  revalidatePath("/admin");
}

export async function saveSkill(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  const payload = {
    name: text(formData, "name"),
    category: text(formData, "category") || null,
    proficiency: Math.min(100, Math.max(0, integer(formData, "proficiency", 50))),
    icon: text(formData, "icon") || null,
    description: text(formData, "description") || null,
    link_url: safeUrl(text(formData, "link_url")),
    sort_order: integer(formData, "sort_order"),
    is_active: checkbox(formData, "is_active"),
  };
  if (!payload.name) return;

  const { error } = id
    ? await supabase.from("skills").update(payload).eq("id", id)
    : await supabase.from("skills").insert(payload);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  revalidatePath("/admin");
}

export async function deleteSkill(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  if (id) {
    const { error } = await supabase.from("skills").delete().eq("id", id);
    if (error) throw new Error(error.message);
  }
  revalidatePath("/");
  revalidatePath("/admin");
}

export async function saveExperience(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  const payload = {
    company: text(formData, "company"),
    role: text(formData, "role"),
    period: text(formData, "period") || null,
    description: text(formData, "description") || null,
    icon: text(formData, "icon") || null,
    status: text(formData, "status") || null,
    link_url: safeUrl(text(formData, "link_url")),
    sort_order: integer(formData, "sort_order"),
    is_active: checkbox(formData, "is_active"),
  };
  if (!payload.company || !payload.role) return;

  const { error } = id
    ? await supabase.from("experience").update(payload).eq("id", id)
    : await supabase.from("experience").insert(payload);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  revalidatePath("/admin");
}

export async function deleteExperience(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  if (id) {
    const { error } = await supabase.from("experience").delete().eq("id", id);
    if (error) throw new Error(error.message);
  }
  revalidatePath("/");
  revalidatePath("/admin");
}

export async function saveSection(formData: FormData) {
  const { supabase } = await requireAdmin();
  const sectionKey = text(formData, "section_key");
  if (!sectionKey) return;

  const { error } = await supabase.from("section_content").upsert({
    section_key: sectionKey,
    label: text(formData, "label") || null,
    title: text(formData, "title") || null,
    accent: text(formData, "accent") || null,
    description: text(formData, "description") || null,
    cta_text: text(formData, "cta_text") || null,
    cta_url: safeUrl(text(formData, "cta_url")),
  });
  if (error) throw new Error(error.message);

  revalidatePath("/");
  revalidatePath("/admin");
}

export async function saveSetting(formData: FormData) {
  const { supabase } = await requireAdmin();
  const settingKey = text(formData, "setting_key");
  if (!settingKey) return;
  const { error } = await supabase.from("settings").upsert({
    setting_key: settingKey,
    setting_value: text(formData, "setting_value"),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/");
  revalidatePath("/admin");
}

export async function saveSocialLink(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  const validatedUrl = safeUrl(text(formData, "url"));
  if (!validatedUrl) throw new Error("Social link URL must use http, https, or mailto.");

  const payload = {
    platform: text(formData, "platform"),
    label: text(formData, "label"),
    url: validatedUrl,
    icon_text: text(formData, "icon_text") || "LK",
    sort_order: integer(formData, "sort_order"),
    is_active: checkbox(formData, "is_active"),
    show_in_hero: checkbox(formData, "show_in_hero"),
    show_in_contact: checkbox(formData, "show_in_contact"),
    show_in_footer: checkbox(formData, "show_in_footer"),
  };

  const { error } = id
    ? await supabase.from("social_links").update(payload).eq("id", id)
    : await supabase.from("social_links").insert(payload);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  revalidatePath("/admin");
}

export async function deleteSocialLink(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  if (id) {
    const { error } = await supabase.from("social_links").delete().eq("id", id);
    if (error) throw new Error(error.message);
  }
  revalidatePath("/");
  revalidatePath("/admin");
}

export async function markMessageRead(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = integer(formData, "id");
  if (id) {
    const { error } = await supabase
      .from("contact_messages")
      .update({ is_read: true })
      .eq("id", id);
    if (error) throw new Error(error.message);
  }
  revalidatePath("/admin");
}
