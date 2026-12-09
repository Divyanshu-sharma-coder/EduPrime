"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireServerRoles } from "@/lib/auth/authorization";

export async function changeUserRole(userId: string, role: "student" | "teacher" | "admin" | "developer") {
  const auth = await requireServerRoles(["admin", "developer"]);
  if ("error" in auth) return { error: auth.error };

  const { error } = await auth.supabase.rpc("set_user_role", {
    target_user_id: userId,
    requested_role: role,
  });
  if (error) return { error: "Unable to change the user's role." };

  revalidatePath("/admin");
  revalidatePath("/developer");
  return { ok: true };
}

export async function addFinanceMember(userId: string) {
  const auth = await requireServerRoles(["admin", "developer"]);
  if ("error" in auth) return { error: auth.error };

  const parsedUserId = z.string().uuid().safeParse(userId);
  if (!parsedUserId.success) return { error: "Select a valid student account." };

  const { data, error } = await auth.supabase.rpc("add_finance_member", {
    target_user_id: parsedUserId.data,
  });
  if (error) return { error: "Unable to add this Finance member." };
  if (!data) return { error: "This account is already a Finance member." };

  revalidatePath("/admin");
  revalidatePath("/finance");
  return { ok: true };
}

export async function removeFinanceMember(userId: string) {
  const auth = await requireServerRoles(["admin", "developer"]);
  if ("error" in auth) return { error: auth.error };

  const parsedUserId = z.string().uuid().safeParse(userId);
  if (!parsedUserId.success) return { error: "Select a valid Finance member." };

  const { data, error } = await auth.supabase.rpc("remove_finance_member", {
    target_user_id: parsedUserId.data,
  });
  if (error) return { error: "Unable to remove this Finance member." };
  if (!data) return { error: "This account is not a Finance member." };

  revalidatePath("/admin");
  revalidatePath("/finance");
  return { ok: true };
}
