// Test helper (P1-6 B2, 2026-11-05): the pre-gate config with every gate OPEN, for tests whose subject
// is not the re-check. A live applyToOne / claim loop refuses to run without a re-check config (fail
// closed), so every live test hands one in; open gates keep each test's own subject unchanged.
import type { PreGatePreferences } from '../../supabase/functions/matcher/tech-pregate.ts';
// Moved to _shared in 7a98b79.
import type { LoadedPreGatePreferences } from '../../supabase/functions/_shared/pregate-config-loader.ts';
import type { SubmitRecheck } from '../src/apply-one.ts';

// No title list, no countries, any remote, no experience ceiling, no graduation year, no salary band: nothing is dropped
// by config (the degree gate takes no config; these tests carry no advanced-degree JD).
export const OPEN_PREGATE_PREFERENCES: PreGatePreferences = { titles: [], keywords: [], excludedKeywords: [], workAuthorizedCountries: null, spokenLanguages: null, graduationYear: null, salaryBand: null, remoteLocationPolicy: 'any', experienceMaxYears: null };

// What applyToOne takes.
export const OPEN_RECHECK: SubmitRecheck = { preferences: OPEN_PREGATE_PREFERENCES };

// What a gateway's loadPreGatePreferences answers.
export const loadOpenPreGatePreferences = async (): Promise<LoadedPreGatePreferences> => ({ kind: 'ok', preferences: OPEN_PREGATE_PREFERENCES });
