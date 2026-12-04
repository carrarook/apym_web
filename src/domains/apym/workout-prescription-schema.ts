import { z } from "zod";

export const workoutPrescriptionInputSchema = z.object({
  memberId: z.string().min(1).max(128),
  trainerUserId: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullable().optional(),
  exercises: z.array(z.object({
    apymExerciseId: z.string().uuid().nullable().optional(),
    exerciseName: z.string().trim().min(1).max(200),
    estimatedMinutesPerSet: z.number().positive().max(60).nullable().optional(),
    restTime: z.number().int().min(0).max(3600).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    sets: z.array(z.object({ repetitions: z.number().int().min(1).max(100) }).strict()).min(1).max(50),
  }).strict()).min(1).max(100),
}).strict();
