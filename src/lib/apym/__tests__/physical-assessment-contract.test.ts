import { normalizePhysicalAssessment } from "../physical-assessment-contract";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("physical assessment contract", () => {
  test("normalizes a strict metric list and trims optional notes", () => {
    const value = normalizePhysicalAssessment({
      sourceEventId: id, assessedAt: "2026-11-22T12:00:00.000Z", notes: "  initial check  ",
      measurements: [
        { metric: "height", value: 172, unit: "cm" },
        { metric: "body_weight", value: 74.25, unit: "kg" },
        { metric: "body_fat_percentage", value: 19.2, unit: "percent" },
      ],
    }, new Date("2026-11-22T13:00:00.000Z"));
    expect(value.measurements).toHaveLength(3);
    expect(value.notes).toBe("initial check");
  });

  test("rejects missing id, future date, duplicate metrics, wrong units, and out-of-range values", () => {
    const base = { sourceEventId: id, assessedAt: "2026-11-22T12:00:00.000Z", measurements: [{ metric: "height", value: 172, unit: "cm" }] };
    expect(() => normalizePhysicalAssessment({ ...base, sourceEventId: "bad" })).toThrow("invalid_source_event_id");
    expect(() => normalizePhysicalAssessment({ ...base, assessedAt: "2026-11-23T12:00:00.000Z" }, new Date("2026-11-22T13:00:00.000Z"))).toThrow("assessment_date_in_future");
    expect(() => normalizePhysicalAssessment({ ...base, measurements: [...base.measurements, ...base.measurements] })).toThrow("duplicate_assessment_metric");
    expect(() => normalizePhysicalAssessment({ ...base, measurements: [{ metric: "height", value: 172, unit: "kg" }] })).toThrow("invalid_assessment_unit");
    expect(() => normalizePhysicalAssessment({ ...base, measurements: [{ metric: "height", value: 500, unit: "cm" }] })).toThrow("assessment_value_out_of_range");
    expect(() => normalizePhysicalAssessment({ ...base, measurements: [{ metric: "unknown", value: 1, unit: "cm" }] })).toThrow("unsupported_assessment_metric");
  });

  test("rejects arbitrary fields and oversized notes", () => {
    expect(() => normalizePhysicalAssessment({ sourceEventId: id, assessedAt: "2026-11-22T12:00:00Z", extra: true, measurements: [{ metric: "height", value: 170, unit: "cm" }] })).toThrow("invalid_assessment_shape");
    expect(() => normalizePhysicalAssessment({ sourceEventId: id, assessedAt: "2026-11-22T12:00:00Z", notes: "x".repeat(501), measurements: [{ metric: "height", value: 170, unit: "cm" }] })).toThrow("invalid_assessment_notes");
  });
});
