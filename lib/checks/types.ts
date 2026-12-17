/** Shared result shape for deterministic, IO-free checks. */

export interface CheckResult {
  check: string;
  passed: boolean;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface RubricCriterion {
  id: string;
  title?: string;
  description?: string;
  /** Required criteria are the denominator of evidence completeness; default true. */
  required?: boolean;
}

export interface PageText {
  document_id: string;
  page_number: number;
  text: string;
}
