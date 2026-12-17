import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface FixturePage {
  document_id: string;
  document_title: string;
  page_number: number;
  text: string;
}

export const FIXTURE_FILES = {
  companyOverview: "01-company-overview.md",
  subprocessorRegister: "02-subprocessor-register.md",
  securitySummary: "03-security-summary.md",
  serviceTerms: "04-service-terms.md",
  retentionAddendum: "05-data-retention-addendum-withheld.md",
} as const;

export type FixtureKey = keyof typeof FIXTURE_FILES;

export const FIXTURE_DOCUMENT_IDS: Record<FixtureKey, string> = {
  companyOverview: "11111111-1111-4111-8111-111111111101",
  subprocessorRegister: "11111111-1111-4111-8111-111111111102",
  securitySummary: "11111111-1111-4111-8111-111111111103",
  serviceTerms: "11111111-1111-4111-8111-111111111104",
  retentionAddendum: "11111111-1111-4111-8111-111111111105",
};

export const FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../demo-fixtures",
);

export function readFixtureSource(key: FixtureKey): string {
  return readFileSync(path.join(FIXTURE_DIR, FIXTURE_FILES[key]), "utf8");
}

/** Splits a fixture markdown file on "## PAGE N" headings into one-based pages. */
export function parseFixturePages(key: FixtureKey): FixturePage[] {
  const raw = readFixtureSource(key);
  const parts = raw.split(/^## PAGE (\d+)\s*$/m);
  const pages: FixturePage[] = [];
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const pageNumber = Number(parts[i]);
    const text = (parts[i + 1] ?? "").trim();
    pages.push({
      document_id: FIXTURE_DOCUMENT_IDS[key],
      document_title: FIXTURE_FILES[key],
      page_number: pageNumber,
      text,
    });
  }
  return pages;
}

export function loadFixturePack(keys: FixtureKey[]): FixturePage[] {
  return keys.flatMap((key) => parseFixturePages(key));
}

export function getFixturePage(key: FixtureKey, pageNumber: number): FixturePage {
  const page = parseFixturePages(key).find((p) => p.page_number === pageNumber);
  if (!page) {
    throw new Error(`Fixture ${key} has no page ${pageNumber}`);
  }
  return page;
}

export const INITIAL_PACKET_KEYS: FixtureKey[] = [
  "companyOverview",
  "subprocessorRegister",
  "securitySummary",
  "serviceTerms",
];

export const DEMO_RUBRIC = [
  {
    id: "retention_deletion",
    title: "Retention period and post-termination deletion",
    description: "Exact contractual or vendor document section describing retention and deletion.",
    required: true,
  },
  {
    id: "subprocessors",
    title: "Subprocessor disclosure and change notification",
    description: "List and relevant notice terms.",
    required: true,
  },
  {
    id: "data_residency",
    title: "Documented storage/processing region",
    description: "Explicit statement in the supplied packet.",
    required: true,
  },
  {
    id: "incident_notice",
    title: "Incident notification commitment",
    description: "Exact notice period or contract clause.",
    required: true,
  },
  {
    id: "security_assurance",
    title: "Available independent security assurance",
    description: "Actual report or attestation scope and date.",
    required: true,
  },
] as const;

export const SAMPLE_AGENT_RESPONSE = {
  summary:
    "The initial packet supports subprocessor disclosure, primary processing region and incident notice. It does not establish retention/deletion or independent security assurance.",
  criteria_results: [
    {
      criterion_id: "retention_deletion",
      status: "missing",
      finding:
        "The supplied packet does not state a retention period or post-termination deletion timeline.",
      evidence: [],
      limitations: [
        "The retention addendum is not part of the supplied initial packet.",
      ],
    },
    {
      criterion_id: "subprocessors",
      status: "supported",
      finding:
        "The subprocessor register lists three fictional subprocessors and states change-notification terms.",
      evidence: [
        {
          document_id: FIXTURE_DOCUMENT_IDS.subprocessorRegister,
          page_number: 1,
          quote_text:
            "This fictional register lists subprocessors used by Northstar Records Cloud in the demonstration scenario.",
          locator: "Subprocessor Register, page 1",
        },
      ],
      limitations: [
        "The register does not include signed contracts or independent audit evidence.",
      ],
    },
    {
      criterion_id: "data_residency",
      status: "supported",
      finding:
        "The service terms state US-East as the customer-selected primary processing region.",
      evidence: [
        {
          document_id: FIXTURE_DOCUMENT_IDS.serviceTerms,
          page_number: 1,
          quote_text:
            "For the fictional Northstar Records Cloud service, the customer-selected primary processing region is US-East.",
          locator: "Service terms, Service region",
        },
      ],
      limitations: [
        "The terms do not restrict every support operation or backup copy to US-East.",
      ],
    },
    {
      criterion_id: "incident_notice",
      status: "supported",
      finding:
        "The service terms commit to notifying the customer within 72 hours after confirming a security incident.",
      evidence: [
        {
          document_id: FIXTURE_DOCUMENT_IDS.serviceTerms,
          page_number: 2,
          quote_text:
            "Northstar will notify the customer without undue delay and no later than seventy-two (72) hours after confirming a security incident affecting the customer's content.",
          locator: "Service terms, Security incident notice",
        },
      ],
      limitations: [
        "This is a fictional contract extract, not legal advice.",
      ],
    },
    {
      criterion_id: "security_assurance",
      status: "missing",
      finding:
        "No independent SOC 2 report, ISO certificate, penetration-test report or external assurance letter is included in the supplied packet.",
      evidence: [],
      limitations: [
        "Vendor-authored control statements are not independent assurance.",
      ],
    },
  ],
  overall_limitations: [
    "This is a draft extraction from a fictional demonstration packet; it is not a verification or acceptance.",
    "Evidence references have not yet passed deterministic quote/page checks.",
  ],
};
