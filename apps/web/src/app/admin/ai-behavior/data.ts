import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { parseBehavior, type GlobalInstruction } from "@helixa/ai/behavior";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";

/**
 * The Global AI Behavior for the admin screens. Platform admins only (spec §15):
 * support staff get a 404, and the database's row-level security returns
 * nothing to anyone else anyway.
 */
export const loadGlobalBehavior = cache(async (path = "/admin/ai-behavior") => {
  const { isAdmin } = await getPlatformContext(path);
  if (!isAdmin) notFound();
  const supabase = await createClient();
  const [settings, instructions] = await Promise.all([
    supabase
      .from("platform_ai_settings")
      .select("config, version, updated_at, updated_by")
      .maybeSingle(),
    supabase
      .from("ai_global_instructions")
      .select("id, title, description, category, priority, enabled, created_at, updated_at")
      .order("priority", { ascending: false })
      .order("updated_at", { ascending: false }),
  ]);
  if (settings.error || !settings.data || instructions.error) {
    throw new Error("Failed to load the Global AI Behavior.");
  }
  const { data: editor } = settings.data.updated_by
    ? await supabase
        .from("profiles")
        .select("email")
        .eq("id", settings.data.updated_by)
        .maybeSingle()
    : { data: null };
  const parsed = parseBehavior(settings.data.config);
  return {
    config: parsed.config,
    valid: parsed.valid,
    version: settings.data.version,
    updatedAt: settings.data.updated_at,
    updatedBy: settings.data.updated_by ? (editor?.email ?? "a platform admin") : null,
    instructions: instructions.data.map((i): GlobalInstruction => ({
      id: i.id,
      title: i.title,
      description: i.description,
      category: i.category as GlobalInstruction["category"],
      priority: i.priority,
      enabled: i.enabled,
      createdAt: i.created_at,
      updatedAt: i.updated_at,
    })),
  };
});
