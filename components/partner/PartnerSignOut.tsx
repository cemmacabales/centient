"use client";

import { useRouter } from "next/navigation";

export default function PartnerSignOut() {
  const router = useRouter();
  async function signOut() {
    await fetch("/api/partner/auth", { method: "DELETE" }).catch(() => {});
    router.replace("/partner/sign-in");
    router.refresh();
  }
  return (
    <button
      type="button"
      onClick={signOut}
      className="rounded-full px-4 py-2 font-body text-sm font-semibold text-primary hover:bg-surface-container"
    >
      Sign out
    </button>
  );
}
