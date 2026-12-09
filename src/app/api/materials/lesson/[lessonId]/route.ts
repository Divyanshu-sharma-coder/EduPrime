import { createClient } from "@/lib/supabase/server";
import { requireLessonAccess, requireLessonStaffAccess } from "@/lib/auth/lesson-access";
import { getAuthorizationContext } from "@/lib/auth/authorization";

export async function GET(_request: Request, { params }: { params: Promise<{ lessonId: string }> }) {
  const { lessonId } = await params;
  const lessonAccess = await requireLessonAccess(lessonId);
  if (!lessonAccess.ok) {
    if (lessonAccess.status === 401 || lessonAccess.status === 500) {
      return Response.json({ error: lessonAccess.error }, { status: lessonAccess.status });
    }

    const staffAccess = await requireLessonStaffAccess(lessonId);
    if (!staffAccess.ok) return Response.json({ error: staffAccess.error }, { status: staffAccess.status });
  }

  const supabase = await createClient();
  const auth = await getAuthorizationContext();
  if ("error" in auth) return Response.json({ error: auth.error }, { status: 401 });

  const { data: materials, error } = await supabase.from("materials")
    .select("id, title, file_name, file_type, file_size, downloadable, created_at, updated_at")
    .eq("lesson_id", lessonId)
    .order("created_at", { ascending: false });
  if (error) return Response.json({ error: "Unable to load lesson materials." }, { status: 500 });
  return Response.json({ materials: materials ?? [] }, { headers: { "Cache-Control": "private, no-store" } });
}
