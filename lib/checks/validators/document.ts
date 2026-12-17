/**
 * Document authorization validator: the cited document_id must be in the authorized
 * input set supplied to the agent (doc 04 §4 step 1 and step 4).
 */

import type { CheckResult } from "../types.ts";

export function checkDocumentAuthorized(input: {
  document_id: string;
  authorized_document_ids: string[];
}): CheckResult {
  const documentId = (input.document_id ?? "").trim();
  if (documentId.length === 0) {
    return {
      check: "document_authorized",
      passed: false,
      code: "DOCUMENT_UNAUTHORIZED",
      message: "document_id is empty.",
      details: { document_id: input.document_id },
    };
  }
  if (!input.authorized_document_ids.includes(documentId)) {
    return {
      check: "document_authorized",
      passed: false,
      code: "DOCUMENT_UNAUTHORIZED",
      message: `document_id "${documentId}" is not in the authorized input set.`,
      details: {
        document_id: documentId,
        authorized_document_count: input.authorized_document_ids.length,
      },
    };
  }
  return {
    check: "document_authorized",
    passed: true,
    code: "DOCUMENT_AUTHORIZED",
    message: `document_id "${documentId}" is in the authorized input set.`,
    details: { document_id: documentId },
  };
}
