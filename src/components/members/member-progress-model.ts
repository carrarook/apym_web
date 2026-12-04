import { PHYSICAL_ASSESSMENT_METRICS, type PhysicalAssessmentMetric } from "@/lib/apym/physical-assessment-contract";

export type ExerciseLoadPointSource = {
  exerciseId: string;
  exerciseName?: string;
  loadKg: number;
  repetitions: number;
  performedAt: string;
};

export type ExerciseLoadTrendPoint = ExerciseLoadPointSource & { dateLabel: string };

export function buildExerciseLoadTrend(
  loads: ExerciseLoadPointSource[],
  exerciseId: string,
  locale = "pt-BR",
): ExerciseLoadTrendPoint[] {
  return loads
    .filter((load) => load.exerciseId === exerciseId)
    .slice()
    .sort((left, right) => Date.parse(left.performedAt) - Date.parse(right.performedAt))
    .map((load) => ({
      ...load,
      dateLabel: new Intl.DateTimeFormat(locale, { dateStyle: "short" }).format(new Date(load.performedAt)),
    }));
}

export function buildPhysicalAssessmentInput(input: {
  assessedAtLocal: string;
  notes: string;
  measurements: Array<{ metric: PhysicalAssessmentMetric; value: number }>;
}) {
  if (input.measurements.length === 0) throw new Error("assessment_measurement_required");
  const measuredAt = new Date(input.assessedAtLocal);
  if (Number.isNaN(measuredAt.valueOf())) throw new Error("invalid_assessment_date");
  const seen = new Set<PhysicalAssessmentMetric>();
  const measurements = input.measurements.map((measurement) => {
    const specification = PHYSICAL_ASSESSMENT_METRICS[measurement.metric];
    if (seen.has(measurement.metric)) throw new Error("duplicate_assessment_metric");
    seen.add(measurement.metric);
    if (!Number.isFinite(measurement.value)
      || measurement.value < specification.min
      || measurement.value > specification.max
      || Math.round(measurement.value * 100) !== measurement.value * 100) {
      throw new Error("assessment_value_out_of_range");
    }
    return {
      metric: measurement.metric,
      value: measurement.value,
      unit: specification.unit,
    };
  });

  return {
    assessedAt: measuredAt.toISOString(),
    notes: input.notes.trim() || null,
    measurements,
  };
}

export type AssessmentEventIdentity = { sourceEventId: string; fingerprint: string };

export function resolveAssessmentEvent(
  current: AssessmentEventIdentity | null,
  payload: { assessedAt: string; notes: string | null; measurements: Array<{ metric: PhysicalAssessmentMetric; value: number; unit: string }> },
  createId: () => string,
): AssessmentEventIdentity {
  const fingerprint = JSON.stringify(payload);
  if (current?.fingerprint === fingerprint) return current;
  return { sourceEventId: createId(), fingerprint };
}

export function localDateTimeValue(value = new Date()): string {
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
