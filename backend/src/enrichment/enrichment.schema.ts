import { z } from 'zod';

/**
 * The shape the model must return.
 *
 * Passed to the API as a JSON schema, so the response is constrained at
 * generation time rather than parsed hopefully afterwards. Descriptions are
 * part of the prompt -- they are what the model reads to decide what belongs in
 * each field, so they are written for the model, not as documentation.
 */
export const IncidentAnalysisSchema = z.object({
  summary: z
    .string()
    .describe(
      'Two or three sentences an on-call engineer can read in five seconds: what is ' +
        'broken, which services are affected, and how long it has been going on.',
    ),
  probableRootCause: z
    .string()
    .describe(
      'The most likely cause, stated plainly. Say so explicitly when the evidence is ' +
        'thin rather than inventing a confident-sounding cause.',
    ),
  suggestedActions: z
    .array(z.string())
    .min(1)
    .max(5)
    .describe(
      'Concrete next steps in priority order, each starting with a verb. Checks and ' +
        'commands, not vague advice like "investigate further".',
    ),
});

/** Structured analysis of one incident. */
export type IncidentAnalysis = z.infer<typeof IncidentAnalysisSchema>;
