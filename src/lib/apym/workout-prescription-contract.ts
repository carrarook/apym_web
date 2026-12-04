export class WorkoutPrescriptionContractError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "WorkoutPrescriptionContractError";
  }
}

type SetInput = { id: string; setIndex: number; repetitions: number };
type ExerciseInput = {
  apymExerciseId: string | null;
  exerciseName: string;
  position: number;
  estimatedMinutesPerSet: number | { toNumber(): number } | null;
  restTime?: number | null;
  Sets: SetInput[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function buildApymWorkoutPrescriptionSnapshot(input: ExerciseInput[]) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 100) {
    throw new WorkoutPrescriptionContractError("prescription_exercises_required");
  }
  const positions = new Set<number>();
  const setIds = new Set<string>();
  const items = [...input].sort((left, right) => left.position - right.position).map((exercise) => {
    const apymExerciseId = exercise.apymExerciseId;
    if (typeof apymExerciseId !== "string" || !UUID.test(apymExerciseId)) {
      throw new WorkoutPrescriptionContractError("apym_exercise_mapping_required");
    }
    if (!Number.isInteger(exercise.position) || exercise.position < 0 || positions.has(exercise.position)) {
      throw new WorkoutPrescriptionContractError("invalid_exercise_order");
    }
    positions.add(exercise.position);
    const name = exercise.exerciseName.trim();
    if (!name || name.length > 200) throw new WorkoutPrescriptionContractError("invalid_exercise_name");
    const estimate = typeof exercise.estimatedMinutesPerSet === "object" && exercise.estimatedMinutesPerSet !== null
      ? exercise.estimatedMinutesPerSet.toNumber()
      : exercise.estimatedMinutesPerSet;
    if (typeof estimate !== "number" || !Number.isFinite(estimate) || estimate <= 0 || estimate > 60) {
      throw new WorkoutPrescriptionContractError("estimated_minutes_per_set_required");
    }
    const restSeconds = exercise.restTime ?? undefined;
    if (restSeconds !== undefined && (!Number.isInteger(restSeconds) || restSeconds < 0 || restSeconds > 3600)) {
      throw new WorkoutPrescriptionContractError("invalid_rest_seconds");
    }
    if (!Array.isArray(exercise.Sets) || exercise.Sets.length < 1 || exercise.Sets.length > 50) {
      throw new WorkoutPrescriptionContractError("prescription_sets_required");
    }
    const sets = [...exercise.Sets].sort((left, right) => left.setIndex - right.setIndex).map((set) => {
      if (!UUID.test(set.id) || setIds.has(set.id.toLowerCase())) {
        throw new WorkoutPrescriptionContractError("stable_unique_set_id_required");
      }
      if (!Number.isInteger(set.setIndex) || set.setIndex < 0 || !Number.isInteger(set.repetitions) || set.repetitions < 1 || set.repetitions > 100) {
        throw new WorkoutPrescriptionContractError("invalid_prescribed_set");
      }
      setIds.add(set.id.toLowerCase());
      return {
        setId: set.id.toLowerCase(),
        repetitions: set.repetitions,
        ...(restSeconds !== undefined ? { restSeconds } : {}),
      };
    });
    return {
      exerciseId: apymExerciseId.toLowerCase(),
      name,
      estimatedMinutesPerSet: estimate,
      sets,
    };
  });
  return { items };
}
