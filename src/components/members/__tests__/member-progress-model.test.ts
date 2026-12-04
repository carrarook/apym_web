import {
  buildExerciseLoadTrend,
  buildPhysicalAssessmentInput,
  resolveAssessmentEvent,
} from "../member-progress-model";

describe("member progress view model", () => {
  it("builds a chronological trend for the selected exercise only", () => {
    const trend = buildExerciseLoadTrend([
      { exerciseId: "ex-a", loadKg: 35, repetitions: 8, performedAt: "2026-11-20T10:00:00.000Z" },
      { exerciseId: "ex-b", loadKg: 100, repetitions: 5, performedAt: "2026-11-18T10:00:00.000Z" },
      { exerciseId: "ex-a", loadKg: 30, repetitions: 10, performedAt: "2026-11-18T10:00:00.000Z" },
    ], "ex-a");

    expect(trend).toEqual([
      expect.objectContaining({ performedAt: "2026-11-18T10:00:00.000Z", loadKg: 30, repetitions: 10 }),
      expect.objectContaining({ performedAt: "2026-11-20T10:00:00.000Z", loadKg: 35, repetitions: 8 }),
    ]);
    const englishTrend = buildExerciseLoadTrend([
      { exerciseId: "ex-a", loadKg: 30, repetitions: 10, performedAt: "2026-11-18T10:00:00.000Z" },
    ], "ex-a", "en");
    expect(englishTrend[0].dateLabel).toBe(new Intl.DateTimeFormat("en", { dateStyle: "short" }).format(new Date("2026-11-18T10:00:00.000Z")));
  });

  it("builds an assessment payload using canonical units and trimmed notes", () => {
    expect(buildPhysicalAssessmentInput({
      assessedAtLocal: "2026-11-22T09:30",
      notes: "  Initial assessment  ",
      measurements: [{ metric: "body_weight", value: 72.5 }, { metric: "height", value: 175 }],
    })).toEqual({
      assessedAt: new Date("2026-11-22T09:30").toISOString(),
      notes: "Initial assessment",
      measurements: [
        { metric: "body_weight", value: 72.5, unit: "kg" },
        { metric: "height", value: 175, unit: "cm" },
      ],
    });
    expect(buildPhysicalAssessmentInput({
      assessedAtLocal: "2026-11-22T09:30",
      notes: "",
      measurements: [{ metric: "body_weight", value: 72 }],
    })).not.toHaveProperty("sourceEventId");
  });

  it("rejects empty, duplicate, and out-of-range measurements before submission", () => {
    const base = {
      assessedAtLocal: "2026-11-22T09:30",
      notes: "",
    };
    expect(() => buildPhysicalAssessmentInput({ ...base, measurements: [] })).toThrow("assessment_measurement_required");
    expect(() => buildPhysicalAssessmentInput({
      ...base,
      measurements: [{ metric: "body_weight", value: 70 }, { metric: "body_weight", value: 71 }],
    })).toThrow("duplicate_assessment_metric");
    expect(() => buildPhysicalAssessmentInput({
      ...base,
      measurements: [{ metric: "body_weight", value: 9.99 }],
    })).toThrow("assessment_value_out_of_range");
    expect(() => buildPhysicalAssessmentInput({
      ...base,
      measurements: [{ metric: "height", value: 170.123 }],
    })).toThrow("assessment_value_out_of_range");
  });

  it("reuses an idempotency key only when retrying the same assessment payload", () => {
    const payload = { assessedAt: "2026-11-22T12:30:00.000Z", notes: null, measurements: [{ metric: "body_weight" as const, value: 70, unit: "kg" }] };
    const first = resolveAssessmentEvent(null, payload, () => "first-event");
    const retry = resolveAssessmentEvent(first, payload, () => "unexpected-new-event");
    const edited = resolveAssessmentEvent(first, { ...payload, notes: "Updated" }, () => "second-event");

    expect(retry).toBe(first);
    expect(edited.sourceEventId).toBe("second-event");
    expect(edited.fingerprint).not.toBe(first.fingerprint);
  });
});
