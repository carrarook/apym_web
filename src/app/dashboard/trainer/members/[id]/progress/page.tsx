"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, Loader2 } from "lucide-react";
import { MemberProgressPanel } from "@/components/members/MemberProgressPanel";

type Overview = { id: string; name: string };

export default function TrainerMemberProgressPage() {
  const params = useParams<{ id: string }>();
  const memberId = params.id;
  const t = useTranslations("memberProgress");
  const [member, setMember] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setMember(null);
    setError(null);
    void fetch(`/api/trainers/assigned-members/${encodeURIComponent(memberId)}/progress-overview`, {
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(response.status === 409 ? "identity" : "access");
        return;
      }
      if (!body || body.id !== memberId || typeof body.name !== "string") {
        setError("unavailable");
        return;
      }
      setMember(body as Overview);
    }).catch((cause: unknown) => {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setError("unavailable");
    });
    return () => controller.abort();
  }, [memberId]);

  return (
    <main className="mx-auto max-w-screen-xl space-y-6 p-4 md:p-6">
      <Link href="/dashboard/workout-prescriptions" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> {t("backToPrescriptions")}
      </Link>
      {member ? (
        <>
          <header>
            <p className="text-sm text-muted-foreground">{t("trainerPageTitle")}</p>
            <h1 className="text-2xl font-semibold">{member.name}</h1>
          </header>
          <MemberProgressPanel memberId={member.id} />
        </>
      ) : error ? (
        <section role="alert" className="rounded-md border p-4 text-sm text-muted-foreground">
          {error === "identity" ? t("identityLinksPending") : error === "access" ? t("trainerAccessDenied") : t("progressUnavailable")}
        </section>
      ) : (
        <Loader2 className="h-5 w-5 animate-spin" aria-label={t("loadingTrainerOverview")} />
      )}
    </main>
  );
}
