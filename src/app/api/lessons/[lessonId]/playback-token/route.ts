import { z } from "zod";
import { requireLessonAccess } from "@/lib/auth/lesson-access";
import { createMuxPlaybackToken } from "@/lib/mux/server";

const lessonIdSchema = z.string().uuid();
const TOKEN_TTL_MS = 15 * 60 * 1000;

export async function POST(_request: Request, { params }: { params: Promise<{ lessonId: string }> }) {
  const parsed = lessonIdSchema.safeParse((await params).lessonId);
  if (!parsed.success) return Response.json({ error: "A valid lesson is required." }, { status: 400 });

  const access = await requireLessonAccess(parsed.data);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (access.lesson.videoStatus !== "ready") {
    return Response.json({ error: "This lesson video is not ready for playback." }, { status: 409 });
  }
  if (!access.lesson.muxPlaybackId) {
    return Response.json({ error: "The ready lesson has no Mux playback ID." }, { status: 503 });
  }

  try {
    const token = await createMuxPlaybackToken(access.lesson.muxPlaybackId);
    return Response.json({
      playbackId: access.lesson.muxPlaybackId,
      token,
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
    }, {
      headers: {
        "Cache-Control": "private, no-store",
        Pragma: "no-cache",
      },
    });
  } catch (error) {
    console.error("Unable to create the Mux playback token.", error);
    return Response.json({ error: "Unable to authorize video playback." }, { status: 500 });
  }
}
