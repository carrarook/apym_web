"use client";

import { useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import useSWR from "swr";
import { Loader2, Plus, Save, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import {
  PHYSICAL_ASSESSMENT_METRICS,
  type PhysicalAssessmentMetric,
} from "@/lib/apym/physical-assessment-contract";
import {
  buildExerciseLoadTrend,
  buildPhysicalAssessmentInput,
  localDateTimeValue,
  resolveAssessmentEvent,
  type AssessmentEventIdentity,
} from "@/components/members/member-progress-model";

type ProgressLoad = {
  exerciseId: string;
  exerciseName?: string;
  loadKg: number;
  repetitions: number;
  performedAt: string;
};
type MemberProgress = { loads: ProgressLoad[] };
type AssessmentRecord = {
  id: string;
  version: number;
  assessedAt: string;
  notes: string | null;
  Trainer: { name: string };
  Measurements: Array<{ metric: string; value: string | number; unit: string }>;
};
type AssessmentResponse = { items: AssessmentRecord[]; canRecord: boolean };
type ApiError = Error & { status?: number };

const metrics = Object.keys(PHYSICAL_ASSESSMENT_METRICS) as PhysicalAssessmentMetric[];

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(body?.error ?? "request_failed") as ApiError;
    error.status = response.status;
    throw error;
  }
  return body as T;
}

function formatNumber(value: number, locale: string, maximumFractionDigits = 1) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value);
}

export function MemberProgressPanel({ memberId }: { memberId: string }) {
  const locale = useLocale();
  const t = useTranslations("memberProgress");
  const { data: assessments, error: assessmentError, isLoading: assessmentsLoading, mutate: refreshAssessments } =
    useSWR<AssessmentResponse>("/api/members/" + encodeURIComponent(memberId) + "/physical-assessments", fetchJson);
  const { data: progress, error: progressError, isLoading: progressLoading } =
    useSWR<MemberProgress>("/api/members/" + encodeURIComponent(memberId) + "/apym-progress", fetchJson);
  const [selectedExerciseId, setSelectedExerciseId] = useState("");
  const [assessedAtLocal, setAssessedAtLocal] = useState(() => localDateTimeValue());
  const [notes, setNotes] = useState("");
  const [measurementDrafts, setMeasurementDrafts] = useState<Array<{ metric: PhysicalAssessmentMetric; value: string }>>([
    { metric: "body_weight", value: "" },
  ]);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const sourceEventId = useRef<AssessmentEventIdentity | null>(null);

  function metricLabel(metric: PhysicalAssessmentMetric): string {
    switch (metric) {
      case "height": return t("metrics.height");
      case "body_weight": return t("metrics.body_weight");
      case "body_fat_percentage": return t("metrics.body_fat_percentage");
      case "chest_circumference": return t("metrics.chest_circumference");
      case "waist_circumference": return t("metrics.waist_circumference");
      case "hip_circumference": return t("metrics.hip_circumference");
      case "arm_circumference": return t("metrics.arm_circumference");
      case "thigh_circumference": return t("metrics.thigh_circumference");
    }
  }

  function assessmentErrorMessage(code: string): string {
    switch (code) {
      case "invalid_assessment_date": return t("errors.invalidDate");
      case "assessment_date_in_future": return t("errors.futureDate");
      case "assessment_measurement_required": return t("errors.measurementRequired");
      case "duplicate_assessment_metric": return t("errors.duplicateMeasurement");
      case "assessment_value_out_of_range":
      case "unsupported_assessment_metric":
      case "invalid_assessment_unit": return t("errors.valueOutOfRange");
      case "invalid_assessment_notes": return t("errors.invalidNotes");
      case "idempotency_key_mismatch": return t("errors.idempotencyMismatch");
      default: return t("assessmentSaveFailed");
    }
  }

  const exerciseOptions = useMemo(() => {
    const unique = new Map<string, string>();
    for (const load of progress?.loads ?? []) {
      unique.set(load.exerciseId, load.exerciseName || t("exercise"));
    }
    return [...unique.entries()].map(([id, name]) => ({ id, name }));
  }, [progress?.loads, t]);
  const activeExerciseId = exerciseOptions.some((item) => item.id === selectedExerciseId)
    ? selectedExerciseId
    : exerciseOptions[0]?.id ?? "";
  const trend = useMemo(
    () => buildExerciseLoadTrend(progress?.loads ?? [], activeExerciseId, locale),
    [progress?.loads, activeExerciseId, locale],
  );
  const usedMetrics = new Set(measurementDrafts.map((item) => item.metric));
  const availableMetrics = metrics.filter((metric) => !usedMetrics.has(metric));

  function updateMeasurement(index: number, update: Partial<{ metric: PhysicalAssessmentMetric; value: string }>) {
    setMeasurementDrafts((current) => current.map((item, currentIndex) =>
      currentIndex === index ? { ...item, ...update } : item,
    ));
  }

  async function submitAssessment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!assessments?.canRecord || saving) return;
    setSaving(true);
    setStatus("");
    try {
      const draft = buildPhysicalAssessmentInput({
        assessedAtLocal,
        notes,
        measurements: measurementDrafts.map((item) => ({ metric: item.metric, value: Number(item.value) })),
      });
      const eventIdentity = resolveAssessmentEvent(sourceEventId.current, {
        assessedAt: draft.assessedAt, notes: draft.notes, measurements: draft.measurements,
      }, () => globalThis.crypto.randomUUID());
      sourceEventId.current = eventIdentity;
      const body = { ...draft, sourceEventId: eventIdentity.sourceEventId };
      const response = await fetch("/api/members/" + encodeURIComponent(memberId) + "/physical-assessments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": eventIdentity.sourceEventId },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? "request_failed");
      sourceEventId.current = null;
      setNotes("");
      setMeasurementDrafts([{ metric: "body_weight", value: "" }]);
      setAssessedAtLocal(localDateTimeValue());
      setStatus(t("assessmentSaved"));
      await refreshAssessments();
    } catch (error) {
      setStatus(assessmentErrorMessage(error instanceof Error ? error.message : ""));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <TrendingUp className="h-4 w-4" /> {t("progressTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {progressLoading && <Loader2 className="h-4 w-4 animate-spin" aria-label={t("loadingProgress")} />}
          {progressError && (
            <p className="text-sm text-muted-foreground">
              {progressError.status === 403
                ? t("loadHistoryDenied")
                : progressError.status === 409
                  ? t("identityLinksPending")
                  : t("progressUnavailable")}
            </p>
          )}
          {progress && (
            <>
              {exerciseOptions.length > 0 ? (
                <>
                  <label className="block space-y-1 text-sm">
                    {t("exercise")}
                    <select
                      className="w-full rounded-md border bg-background p-2"
                      value={activeExerciseId}
                      onChange={(event) => setSelectedExerciseId(event.target.value)}
                    >
                      {exerciseOptions.map((exercise) => (
                        <option key={exercise.id} value={exercise.id}>{exercise.name}</option>
                      ))}
                    </select>
                  </label>
                  {trend.length > 0 ? (
                    <>
                      <div className="h-56 w-full" role="img" aria-label={t("chartAria", { exercise: exerciseOptions.find((item) => item.id === activeExerciseId)?.name ?? t("exercise") })}>
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={trend} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" />
                            <XAxis dataKey="dateLabel" minTickGap={16} />
                            <YAxis unit=" kg" width={58} />
                            <Tooltip
                              labelFormatter={(_label, rows) => rows?.[0]?.payload?.performedAt
                                ? new Date(rows[0].payload.performedAt).toLocaleString(locale)
                                : ""}
                              formatter={(value, name, item) => name === "loadKg"
                                ? [t("loadValue", { load: formatNumber(Number(value), locale), repetitions: item.payload.repetitions }), t("loadLabel")]
                                : [value, name]}
                            />
                            <Line type="monotone" dataKey="loadKg" stroke="hsl(var(--primary))" strokeWidth={2} dot />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                      <p className="text-xs text-muted-foreground">{t("loadPointHint")}</p>
                    </>
                  ) : <p className="text-sm text-muted-foreground">{t("noSetsForExercise")}</p>}
                </>
              ) : <p className="text-sm text-muted-foreground">{t("noSetsYet")}</p>}
            </>
          )}
        </CardContent>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("assessmentFormTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            {assessmentsLoading && <Loader2 className="mb-3 h-4 w-4 animate-spin" aria-label={t("loadingAssessments")} />}
            {assessmentError && <p className="mb-3 text-sm text-destructive">{t("assessmentLoadFailed")}</p>}
            {assessments?.canRecord ? (
              <form className="space-y-3" onSubmit={(event) => void submitAssessment(event)}>
                <label className="block space-y-1 text-sm">
                  {t("assessmentDate")}
                  <input
                    type="datetime-local"
                    required
                    className="w-full rounded-md border bg-background p-2"
                    value={assessedAtLocal}
                    onChange={(event) => setAssessedAtLocal(event.target.value)}
                  />
                </label>
                {measurementDrafts.map((measurement, index) => {
                  const specification = PHYSICAL_ASSESSMENT_METRICS[measurement.metric];
                  return (
                    <div className="grid grid-cols-[1fr_8rem_auto] items-end gap-2" key={index}>
                      <label className="block space-y-1 text-sm">
                        {t("measurement")}
                        <select
                          className="w-full rounded-md border bg-background p-2"
                          value={measurement.metric}
                          onChange={(event) => updateMeasurement(index, { metric: event.target.value as PhysicalAssessmentMetric })}
                        >
                          {metrics.map((metric) => <option key={metric} value={metric}>{metricLabel(metric)}</option>)}
                        </select>
                      </label>
                      <label className="block space-y-1 text-sm">
                        {t("valueInUnit", { unit: specification.unit })}
                        <input
                          className="w-full rounded-md border bg-background p-2"
                          type="number"
                          min={specification.min}
                          max={specification.max}
                          step="0.01"
                          required
                          value={measurement.value}
                          onChange={(event) => updateMeasurement(index, { value: event.target.value })}
                        />
                      </label>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={t("removeMeasurement", { metric: metricLabel(measurement.metric) })}
                        disabled={measurementDrafts.length === 1}
                        onClick={() => setMeasurementDrafts((current) => current.filter((_item, currentIndex) => currentIndex !== index))}
                      >
                        ×
                      </Button>
                    </div>
                  );
                })}
                <Button
                  type="button"
                  variant="outline"
                  disabled={availableMetrics.length === 0 || measurementDrafts.length >= 8}
                  onClick={() => setMeasurementDrafts((current) => [...current, { metric: availableMetrics[0], value: "" }])}
                >
                  <Plus className="mr-2 h-4 w-4" /> {t("addMeasurement")}
                </Button>
                <label className="block space-y-1 text-sm">
                  {t("notes")}
                  <textarea className="w-full rounded-md border bg-background p-2" maxLength={500} value={notes} onChange={(event) => setNotes(event.target.value)} />
                </label>
                <Button type="submit" disabled={saving || assessmentsLoading}>
                  {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                  {saving ? t("savingAssessment") : t("recordAssessment")}
                </Button>
                {status && <p role="status" className="text-sm text-muted-foreground">{status}</p>}
              </form>
            ) : !assessmentError && !assessmentsLoading ? (
              <p className="text-sm text-muted-foreground">{t("teacherOnly")}</p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">{t("assessmentHistoryTitle")}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {assessments?.items.length ? assessments.items.map((assessment) => (
              <article className="rounded-md border p-3" key={assessment.id}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-medium">{t("assessmentVersion", { version: assessment.version })}</h3>
                  <time className="text-xs text-muted-foreground" dateTime={assessment.assessedAt}>
                    {new Date(assessment.assessedAt).toLocaleString(locale)}
                  </time>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{t("recordedBy", { name: assessment.Trainer.name })}</p>
                <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
                  {assessment.Measurements.map((measurement) => (
                    <li key={measurement.metric}>
                      {metricLabel(measurement.metric.toLowerCase() as PhysicalAssessmentMetric)}:{" "}
                      {formatNumber(Number(measurement.value), locale, 2)} {measurement.unit}
                    </li>
                  ))}
                </ul>
                {assessment.notes && <p className="mt-2 text-sm text-muted-foreground">{assessment.notes}</p>}
              </article>
            )) : !assessmentsLoading && !assessmentError
              ? <p className="text-sm text-muted-foreground">{t("noAssessments")}</p>
              : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
