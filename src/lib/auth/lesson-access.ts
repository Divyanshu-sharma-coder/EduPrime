import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAuthorizationContext } from "@/lib/auth/authorization";

type AccessFailure = {
  ok: false;
  status: 401 | 403 | 404 | 500;
  error: string;
};

type LessonContext = {
  id: string;
  moduleId: string;
  courseId: string;
  teacherId: string;
  courseStatus: string;
  isPublished: boolean;
  isPreview: boolean;
  videoStatus: string | null;
  muxPlaybackId: string | null;
};

async function loadLessonContext(lessonId: string): Promise<LessonContext | AccessFailure> {
  const admin = createAdminClient();
  const { data: lesson, error: lessonError } = await admin
    .from("lessons")
    .select("id, module_id, is_published, is_preview, video_status, mux_playback_id")
    .eq("id", lessonId)
    .maybeSingle();

  if (lessonError) return { ok: false, status: 500, error: "Unable to verify the lesson." };
  if (!lesson) return { ok: false, status: 404, error: "Lesson not found." };

  const { data: module, error: moduleError } = await admin
    .from("modules")
    .select("id, course_id")
    .eq("id", lesson.module_id)
    .maybeSingle();

  if (moduleError) return { ok: false, status: 500, error: "Unable to verify the lesson course." };
  if (!module) return { ok: false, status: 404, error: "Lesson course not found." };

  const { data: course, error: courseError } = await admin
    .from("courses")
    .select("id, teacher_id, status")
    .eq("id", module.course_id)
    .maybeSingle();

  if (courseError) return { ok: false, status: 500, error: "Unable to verify the lesson course." };
  if (!course) return { ok: false, status: 404, error: "Lesson course not found." };

  return {
    id: lesson.id,
    moduleId: module.id,
    courseId: course.id,
    teacherId: course.teacher_id,
    courseStatus: course.status,
    isPublished: lesson.is_published,
    isPreview: lesson.is_preview,
    videoStatus: lesson.video_status,
    muxPlaybackId: lesson.mux_playback_id,
  };
}

async function getSignedInUser() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { ok: false as const, failure: { ok: false as const, status: 401 as const, error: "You must be signed in." } };
  return { ok: true as const, user };
}

export async function requireLessonAccess(lessonId: string) {
  const session = await getSignedInUser();
  if (!session.ok) return session.failure;

  const lesson = await loadLessonContext(lessonId);
  if ("ok" in lesson) return lesson;
  if (lesson.courseStatus !== "published" || !lesson.isPublished) {
    return { ok: false as const, status: 403 as const, error: "This lesson is not available." };
  }

  if (!lesson.isPreview) {
    const admin = createAdminClient();
    const { data: enrollment, error } = await admin
      .from("enrollments")
      .select("expires_at")
      .eq("user_id", session.user.id)
      .eq("course_id", lesson.courseId)
      .eq("status", "active")
      .maybeSingle();

    if (error) return { ok: false as const, status: 500 as const, error: "Unable to verify course enrollment." };
    if (!enrollment || (enrollment.expires_at && new Date(enrollment.expires_at).getTime() <= Date.now())) {
      return { ok: false as const, status: 403 as const, error: "An active course enrollment is required." };
    }
  }

  return { ok: true as const, user: session.user, lesson };
}

export async function requireCourseAccess(courseId: string) {
  const session = await getSignedInUser();
  if (!session.ok) return session.failure;

  const admin = createAdminClient();
  const { data: course, error: courseError } = await admin
    .from("courses")
    .select("id, status")
    .eq("id", courseId)
    .maybeSingle();

  if (courseError) return { ok: false as const, status: 500 as const, error: "Unable to verify the course." };
  if (!course) return { ok: false as const, status: 404 as const, error: "Course not found." };
  if (course.status !== "published") return { ok: false as const, status: 403 as const, error: "This course is not available." };

  const { data: enrollment, error } = await admin
    .from("enrollments")
    .select("expires_at")
    .eq("user_id", session.user.id)
    .eq("course_id", course.id)
    .eq("status", "active")
    .maybeSingle();

  if (error) return { ok: false as const, status: 500 as const, error: "Unable to verify course enrollment." };
  if (!enrollment || (enrollment.expires_at && new Date(enrollment.expires_at).getTime() <= Date.now())) {
    return { ok: false as const, status: 403 as const, error: "An active course enrollment is required." };
  }

  return { ok: true as const, user: session.user, courseId: course.id };
}

export async function requireCourseStaffAccess(courseId: string) {
  const auth = await getAuthorizationContext();
  if ("error" in auth) return { ok: false as const, status: 401 as const, error: auth.error };
  if (!["teacher", "admin", "developer"].includes(auth.role)) {
    return { ok: false as const, status: 403 as const, error: "Course staff access is required." };
  }

  const admin = createAdminClient();
  const { data: course, error } = await admin
    .from("courses")
    .select("id, teacher_id")
    .eq("id", courseId)
    .maybeSingle();

  if (error) return { ok: false as const, status: 500 as const, error: "Unable to verify the course." };
  if (!course) return { ok: false as const, status: 404 as const, error: "Course not found." };
  if (auth.role === "teacher" && course.teacher_id !== auth.user.id) {
    return { ok: false as const, status: 403 as const, error: "You can only manage your own courses." };
  }

  return { ok: true as const, user: auth.user, courseId: course.id };
}

export async function requireLessonStaffAccess(lessonId: string) {
  const auth = await getAuthorizationContext();
  if ("error" in auth) return { ok: false as const, status: 401 as const, error: auth.error };
  if (!["teacher", "admin", "developer"].includes(auth.role)) {
    return { ok: false as const, status: 403 as const, error: "Course staff access is required." };
  }

  const lesson = await loadLessonContext(lessonId);
  if ("ok" in lesson) return lesson;
  if (auth.role === "teacher" && lesson.teacherId !== auth.user.id) {
    return { ok: false as const, status: 403 as const, error: "You can only manage lessons in your own courses." };
  }

  return { ok: true as const, user: auth.user, lesson };
}
