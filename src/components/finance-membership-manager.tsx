"use client";

import { useMemo, useState } from "react";
import { addFinanceMember, removeFinanceMember } from "@/app/admin/actions";

type FinanceUser = {
  id: string;
  name: string;
  role: "developer" | "admin" | "teacher" | "student";
};

export function FinanceMembershipManager({
  users,
  memberIds,
}: {
  users: FinanceUser[];
  memberIds: string[];
}) {
  const [members, setMembers] = useState(memberIds);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const memberSet = useMemo(() => new Set(members), [members]);
  const candidates = users.filter((user) => user.role === "student" && !memberSet.has(user.id));

  async function addMember() {
    if (!selectedUserId) return;
    setSaving(true);
    setMessage(null);
    const result = await addFinanceMember(selectedUserId);
    if (result.error) {
      setMessage(result.error);
      setSaving(false);
      return;
    }

    setMembers((current) => [...current, selectedUserId]);
    setSelectedUserId("");
    setMessage("Finance membership added.");
    setSaving(false);
  }

  async function removeMember(userId: string) {
    setSaving(true);
    setMessage(null);
    const result = await removeFinanceMember(userId);
    if (result.error) {
      setMessage(result.error);
      setSaving(false);
      return;
    }

    setMembers((current) => current.filter((id) => id !== userId));
    setMessage("Finance membership removed.");
    setSaving(false);
  }

  const memberUsers = members.map((id) => users.find((user) => user.id === id)).filter((user): user is FinanceUser => Boolean(user));

  return <section className="control-card finance-membership-manager">
    <div className="control-card-heading">
      <div><span className="section-kicker">Department access</span><h2>Finance members</h2></div>
      <span className="teacher-count">{memberUsers.length}</span>
    </div>
    <p>Finance membership grants read-only access to the sanitized transaction view. Platform roles remain unchanged.</p>
    {message ? <p className={message.endsWith("added.") || message.endsWith("removed.") ? "control-success" : "control-error"} role="status">{message}</p> : null}
    <div className="finance-member-add">
      <label htmlFor="finance-member">Add a student account to Finance</label>
      <select id="finance-member" value={selectedUserId} onChange={(event) => setSelectedUserId(event.target.value)} disabled={saving || candidates.length === 0}>
        <option value="">Select a student</option>
        {candidates.map((user) => <option key={user.id} value={user.id}>{user.name || "Unnamed user"} · {user.id.slice(0, 8)}</option>)}
      </select>
      <button className="btn btn-gold" type="button" onClick={() => void addMember()} disabled={saving || !selectedUserId}>Add Finance member</button>
    </div>
    {memberUsers.length === 0 ? <p>No Finance members are assigned.</p> : <div className="finance-member-list">
      {memberUsers.map((user) => <div className="finance-member-row" key={user.id}>
        <span><strong>{user.name || "Unnamed user"}</strong><small>{user.id}</small></span>
        <button className="text-button" type="button" onClick={() => void removeMember(user.id)} disabled={saving}>Remove</button>
      </div>)}
    </div>}
  </section>;
}
