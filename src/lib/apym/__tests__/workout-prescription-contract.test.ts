import { buildApymWorkoutPrescriptionSnapshot, WorkoutPrescriptionContractError } from "@/lib/apym/workout-prescription-contract";

const exerciseA = "11111111-1111-4111-8111-111111111111";
const exerciseB = "22222222-2222-4222-8222-222222222222";
const setA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const setB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("buildApymWorkoutPrescriptionSnapshot", () => {
  it("preserves prescribed exercise and set order with stable APYM catalog and set IDs", () => {
    const result = buildApymWorkoutPrescriptionSnapshot([
      { apymExerciseId: exerciseB, exerciseName: "B", position: 1, estimatedMinutesPerSet: 1.5, restTime: 45, Sets: [{ id: setB, setIndex: 0, repetitions: 8 }] },
      { apymExerciseId: exerciseA, exerciseName: "A", position: 0, estimatedMinutesPerSet: { toNumber: () => 2.25 }, restTime: 60, Sets: [{ id: setA, setIndex: 0, repetitions: 12 }] },
    ]);

    expect(result.items.map((item) => item.exerciseId)).toEqual([exerciseA, exerciseB]);
    expect(result.items[0]).toMatchObject({ name: "A", estimatedMinutesPerSet: 2.25, sets: [{ setId: setA, repetitions: 12, restSeconds: 60 }] });
  });

  it("fails closed when any exercise lacks catalog mapping, estimate or stable sets", () => {
    const missingCatalog = [{ apymExerciseId: null, exerciseName: "A", position: 0, estimatedMinutesPerSet: 2, Sets: [{ id: setA, setIndex: 0, repetitions: 10 }] }];
    const missingEstimate = [{ apymExerciseId: exerciseA, exerciseName: "A", position: 0, estimatedMinutesPerSet: null, Sets: [{ id: setA, setIndex: 0, repetitions: 10 }] }];
    const missingSet = [{ apymExerciseId: exerciseA, exerciseName: "A", position: 0, estimatedMinutesPerSet: 2, Sets: [] }];

    for (const input of [missingCatalog, missingEstimate, missingSet]) {
      expect(() => buildApymWorkoutPrescriptionSnapshot(input)).toThrow(WorkoutPrescriptionContractError);
    }
  });

  it("rejects duplicate stable set IDs and invalid estimates", () => {
    expect(() => buildApymWorkoutPrescriptionSnapshot([{
      apymExerciseId: exerciseA, exerciseName: "A", position: 0, estimatedMinutesPerSet: 0, Sets: [{ id: setA, setIndex: 0, repetitions: 10 }],
    }])).toThrow(WorkoutPrescriptionContractError);
    expect(() => buildApymWorkoutPrescriptionSnapshot([{
      apymExerciseId: exerciseA, exerciseName: "A", position: 0, estimatedMinutesPerSet: 2, Sets: [{ id: setA, setIndex: 0, repetitions: 10 }, { id: setA, setIndex: 1, repetitions: 10 }],
    }])).toThrow(WorkoutPrescriptionContractError);
  });
});
