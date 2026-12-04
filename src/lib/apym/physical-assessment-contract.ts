export const PHYSICAL_ASSESSMENT_METRICS = {
  height: { unit: "cm", min: 50, max: 250 },
  body_weight: { unit: "kg", min: 10, max: 400 },
  body_fat_percentage: { unit: "percent", min: 1, max: 80 },
  chest_circumference: { unit: "cm", min: 5, max: 200 },
  waist_circumference: { unit: "cm", min: 5, max: 200 },
  hip_circumference: { unit: "cm", min: 5, max: 200 },
  arm_circumference: { unit: "cm", min: 5, max: 200 },
  thigh_circumference: { unit: "cm", min: 5, max: 200 },
} as const;

export type PhysicalAssessmentMetric = keyof typeof PHYSICAL_ASSESSMENT_METRICS;
export type PhysicalAssessmentInput = {
  sourceEventId: string;
  assessedAt: string;
  notes: string | null;
  measurements: Array<{ metric: PhysicalAssessmentMetric; value: number; unit: string }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEYS = new Set(["sourceEventId", "assessedAt", "notes", "measurements"]);

export function normalizePhysicalAssessment(input: unknown, now = new Date()): PhysicalAssessmentInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid_assessment_shape");
  const body = input as Record<string, unknown>;
  if (Object.keys(body).some((key) => !KEYS.has(key))
    || typeof body.sourceEventId !== "string" || typeof body.assessedAt !== "string"
    || !Array.isArray(body.measurements)) throw new Error("invalid_assessment_shape");
  if (!UUID.test(body.sourceEventId)) throw new Error("invalid_source_event_id");
  const measuredAt = new Date(body.assessedAt);
  if (Number.isNaN(measuredAt.valueOf()) || !/(Z|[+-]\\d{2}:?\\d{2})$/i.test(body.assessedAt)) {
    throw new Error("invalid_assessment_date");
  }
  if (measuredAt > now) throw new Error("assessment_date_in_future");
  if (body.notes !== undefined && body.notes !== null && (typeof body.notes !== "string" || body.notes.length > 500)) {
    throw new Error("invalid_assessment_notes");
  }
  if (body.measurements.length < 1 || body.measurements.length > 8) throw new Error("invalid_assessment_measurements");

  const seen = new Set<string>();
  const measurements = body.measurements.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid_assessment_measurement");
    const item = raw as Record<string, unknown>;
    if (Object.keys(item).sort().join(",") !== "metric,unit,value"
      || typeof item.metric !== "string" || !(item.metric in PHYSICAL_ASSESSMENT_METRICS)) {
      throw new Error("unsupported_assessment_metric");
    }
    const metric = item.metric as PhysicalAssessmentMetric;
    const specification = PHYSICAL_ASSESSMENT_METRICS[metric];
    if (seen.has(metric)) throw new Error("duplicate_assessment_metric");
    seen.add(metric);
    if (item.unit !== specification.unit) throw new Error("invalid_assessment_unit");
    if (typeof item.value !== "number" || !Number.isFinite(item.value)
      || item.value < specification.min || item.value > specification.max
      || Math.round(item.value * 100) !== item.value * 100) {
      throw new Error("assessment_value_out_of_range");
    }
    return { metric, value: item.value, unit: specification.unit };
  }).sort((left, right) => left.metric.localeCompare(right.metric));

  return {
    sourceEventId: body.sourceEventId.toLowerCase(),
    assessedAt: measuredAt.toISOString(),
    notes: typeof body.notes === "string" ? body.notes.trim() || null : null,
    measurements,
  };
}
