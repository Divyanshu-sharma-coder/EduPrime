import { notFound } from "next/navigation";
import { CourseDetailPage } from "@/components/public-pages";
import { createClient } from "@/lib/supabase/server";
import type { CatalogCourse } from "@/lib/courses";

export const instant = false;

export default async function CourseRoute({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: publicCourse, error: publicCourseError } = await supabase
    .from("published_course_catalog")
    .select("id, slug, title, short_description, description, thumbnail, price, level, language, category_id, teacher_id, teacher_name, status")
    .eq("slug", slug)
    .maybeSingle();

  if (publicCourseError) throw new Error("Unable to load the published course.");

  if (publicCourse) {
    const [{ data: modules, error: modulesError }, { data: lessons, error: lessonsError }] = await Promise.all([
      supabase.from("modules").select("id, title, position").eq("course_id", publicCourse.id).order("position"),
      supabase.from("published_course_syllabus")
        .select("lesson_id, module_id, lesson_title, lesson_duration, lesson_position, is_preview")
        .eq("course_id", publicCourse.id)
        .order("lesson_position"),
    ]);

    if (modulesError || lessonsError) throw new Error("Unable to load the published course syllabus.");

    const courseModules = (modules ?? []).map((module) => ({
      ...module,
      lessons: (lessons ?? [])
        .filter((lesson) => lesson.module_id === module.id)
        .map((lesson) => ({
          id: lesson.lesson_id,
          title: lesson.lesson_title,
          position: lesson.lesson_position,
          duration: lesson.lesson_duration,
          is_preview: lesson.is_preview,
        })),
    }));

    return <CourseDetailPage course={{
      ...publicCourse,
      price: Number(publicCourse.price),
      short_description: publicCourse.short_description || publicCourse.description,
      modules: courseModules,
    } as CatalogCourse} />;
  }

  const { data: course, error: courseError } = await supabase
    .from("courses")
    .select("id, slug, title, short_description, description, thumbnail, price, level, language, category_id, teacher_id, status")
    .eq("slug", slug)
    .maybeSingle();
  if (courseError) throw new Error("Unable to load the course.");
  if (!course) notFound();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) notFound();
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (course.teacher_id !== user.id && !["admin", "developer"].includes(profile?.role ?? "")) notFound();

  const [{ data: modules, error: modulesError }, { data: teacher, error: teacherError }] = await Promise.all([
    supabase.from("modules")
      .select("id, title, position, lessons(id, title, position, duration, is_preview, is_published)")
      .eq("course_id", course.id)
      .order("position"),
    supabase.from("profiles").select("name").eq("id", course.teacher_id).maybeSingle(),
  ]);
  if (modulesError || teacherError) throw new Error("Unable to load the course syllabus.");

  return <CourseDetailPage course={{
    ...course,
    price: Number(course.price),
    short_description: course.short_description || course.description,
    teacher_name: teacher?.name || "EduPrime instructor",
    modules: (modules ?? []).map((module) => ({
      ...module,
      lessons: (module.lessons ?? [])
        .filter((lesson) => lesson.is_published)
        .map((lesson) => ({
          id: lesson.id,
          title: lesson.title,
          position: lesson.position,
          duration: lesson.duration,
          is_preview: lesson.is_preview,
        })),
    })),
  } as CatalogCourse} />;
}
