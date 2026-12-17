#!/usr/bin/env python3
"""Build the fictional vendor fixture PDFs from demo-fixtures/*.md.

Why this exists
---------------
Evidence in SpaceCoord is page-anchored: a finding cites a document, a 1-based page number and
a quoted passage, and the deterministic checker proves the quote occurs on that page of the
extracted text. The PDFs therefore need EXTRACTABLE text (no OCR, no rasterised pages),
DETERMINISTIC page breaks (one `## PAGE N` section in the Markdown == exactly one PDF page) and
the fictional-material notice on every page footer.

Source of truth is the Markdown in demo-fixtures/. This script is the only place that decides
pagination; it fails loudly if a page would overflow onto a second physical page.

Usage
-----
    python3 scripts/build_fixtures.py                 # build + verify with pypdf if installed
    python3 scripts/build_fixtures.py --no-verify
    python3 scripts/build_fixtures.py --source-dir demo-fixtures --out-dir demo-fixtures/pdf

Requires reportlab (pip install reportlab). pypdf is optional and used only for verification.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

try:
    from reportlab import rl_config
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import LETTER
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import inch
    from reportlab.platypus import (
        PageBreak,
        Paragraph,
        SimpleDocTemplate,
        Spacer,
        Table,
        TableStyle,
    )
except ImportError:  # pragma: no cover - dependency hint
    sys.exit("reportlab is required: pip install reportlab")

try:  # optional verification dependency
    from pypdf import PdfReader
except ImportError:  # pragma: no cover
    PdfReader = None  # type: ignore[assignment]

NOTICE = "FICTIONAL DEMONSTRATION MATERIAL — NOT A REAL VENDOR DOCUMENT"

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE_DIR = REPO_ROOT / "demo-fixtures"
DEFAULT_OUT_DIR = REPO_ROOT / "demo-fixtures" / "pdf"

PAGE_MARKER_RE = re.compile(r"^##\s+PAGE\s+(\d+)\s*$")
NOTICE_LINE_RE = re.compile(r"^#\s+FICTIONAL DEMONSTRATION MATERIAL")
TITLE_RE = re.compile(r"^#\s+(.+?)\s*$")

LEFT_MARGIN = 0.9 * inch
RIGHT_MARGIN = 0.9 * inch
TOP_MARGIN = 0.85 * inch
BOTTOM_MARGIN = 1.0 * inch
CONTENT_WIDTH = LETTER[0] - LEFT_MARGIN - RIGHT_MARGIN


@dataclass(frozen=True)
class Fixture:
    source: str
    output: str
    document_id: str
    withheld: bool = False


FIXTURES: tuple[Fixture, ...] = (
    Fixture("01-company-overview.md", "northstar-company-overview.pdf", "NS-FICT-001"),
    Fixture("02-subprocessor-register.md", "northstar-subprocessor-register.pdf", "NS-FICT-002"),
    Fixture("03-security-summary.md", "northstar-security-summary.pdf", "NS-FICT-003"),
    Fixture("04-service-terms.md", "northstar-service-terms.pdf", "NS-FICT-004"),
    Fixture(
        "05-data-retention-addendum-withheld.md",
        "northstar-data-retention-addendum.pdf",
        "NS-FICT-005",
        withheld=True,
    ),
)


@dataclass
class ParsedDocument:
    fixture: Fixture
    title: str
    pages: list[str] = field(default_factory=list)  # markdown body per page, index 0 == page 1


def parse_markdown(path: Path, fixture: Fixture) -> ParsedDocument:
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines()

    title = ""
    preamble: list[str] = []
    pages: list[list[str]] = []
    current: list[str] | None = None

    for line in lines:
        if NOTICE_LINE_RE.match(line):
            # The notice is rendered as a footer on every page, not as body text.
            continue
        marker = PAGE_MARKER_RE.match(line)
        if marker:
            number = int(marker.group(1))
            if number != len(pages) + 1:
                raise ValueError(
                    f"{path.name}: expected PAGE {len(pages) + 1}, found PAGE {number}; "
                    "page markers must be sequential starting at 1"
                )
            current = []
            pages.append(current)
            continue
        if current is None:
            preamble.append(line)
            heading = TITLE_RE.match(line)
            if heading and not title:
                title = heading.group(1).strip()
            continue
        current.append(line)

    if not pages:
        raise ValueError(f"{path.name}: no '## PAGE N' sections found")
    if not title:
        raise ValueError(f"{path.name}: no '# ' document title found")

    # The preamble (document title and anything before PAGE 1) belongs to page 1.
    page_texts = ["\n".join(preamble).strip() + "\n\n" + "\n".join(pages[0]).strip()]
    page_texts.extend("\n".join(page).strip() for page in pages[1:])
    return ParsedDocument(fixture=fixture, title=title, pages=page_texts)


# ---------------------------------------------------------------------------
# Minimal Markdown -> ReportLab rendering (headings, paragraphs, bullets,
# blockquotes, pipe tables, **bold**). No HTML, no images, no external fonts.
# ---------------------------------------------------------------------------


def inline_markup(text: str) -> str:
    escaped = html.escape(text, quote=False)
    escaped = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped)
    return escaped


def build_styles() -> dict[str, ParagraphStyle]:
    base = ParagraphStyle(
        "body",
        fontName="Helvetica",
        fontSize=10.2,
        leading=14.4,
        spaceAfter=7,
        textColor=colors.HexColor("#111111"),
    )
    return {
        "body": base,
        "h1": ParagraphStyle(
            "h1",
            parent=base,
            fontName="Helvetica-Bold",
            fontSize=17,
            leading=21,
            spaceAfter=10,
        ),
        "h2": ParagraphStyle(
            "h2",
            parent=base,
            fontName="Helvetica-Bold",
            fontSize=12.5,
            leading=16,
            spaceBefore=8,
            spaceAfter=6,
        ),
        "h3": ParagraphStyle(
            "h3",
            parent=base,
            fontName="Helvetica-Bold",
            fontSize=11,
            leading=15,
            spaceBefore=6,
            spaceAfter=4,
        ),
        "bullet": ParagraphStyle(
            "bullet",
            parent=base,
            leftIndent=16,
            bulletIndent=4,
            spaceAfter=3,
        ),
        "quote": ParagraphStyle(
            "quote",
            parent=base,
            leftIndent=18,
            rightIndent=6,
            textColor=colors.HexColor("#1f1f1f"),
            spaceBefore=2,
            spaceAfter=8,
        ),
        "cell": ParagraphStyle(
            "cell",
            parent=base,
            fontSize=9.2,
            leading=12,
            spaceAfter=0,
        ),
        "cell_header": ParagraphStyle(
            "cell_header",
            parent=base,
            fontName="Helvetica-Bold",
            fontSize=9.2,
            leading=12,
            spaceAfter=0,
        ),
        "meta": ParagraphStyle(
            "meta",
            parent=base,
            fontSize=9.6,
            leading=13.5,
            spaceAfter=4,
        ),
    }


def is_table_line(line: str) -> bool:
    stripped = line.strip()
    return stripped.startswith("|") and stripped.endswith("|") and len(stripped) > 2


def split_table_row(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def is_separator_row(cells: list[str]) -> bool:
    return all(re.fullmatch(r":?-{2,}:?", cell) for cell in cells if cell) and any(cells)


def render_table(rows: list[list[str]], styles: dict[str, ParagraphStyle]) -> Table:
    header = rows[0]
    body = [row for row in rows[1:] if not is_separator_row(row)]
    column_count = max(len(row) for row in rows)
    weights: list[float] = []
    for column in range(column_count):
        longest = 0
        for row in rows:
            if column < len(row):
                longest = max(longest, len(row[column]))
        weights.append(float(max(longest, 8)))
    total = sum(weights)
    widths = [CONTENT_WIDTH * weight / total for weight in weights]

    data = [[Paragraph(inline_markup(cell), styles["cell_header"]) for cell in header]]
    for row in body:
        padded = row + [""] * (column_count - len(row))
        data.append([Paragraph(inline_markup(cell), styles["cell"]) for cell in padded])

    table = Table(data, colWidths=widths, hAlign="LEFT")
    table.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#999999")),
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#ececec")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    return table


def render_page(markdown: str, styles: dict[str, ParagraphStyle]) -> list[object]:
    flowables: list[object] = []
    lines = markdown.splitlines()
    index = 0
    paragraph: list[str] = []

    def flush_paragraph() -> None:
        if not paragraph:
            return
        text = " ".join(part.strip() for part in paragraph if part.strip())
        paragraph.clear()
        if text:
            flowables.append(Paragraph(inline_markup(text), styles["body"]))

    while index < len(lines):
        line = lines[index]
        stripped = line.strip()

        if stripped == "":
            flush_paragraph()
            index += 1
            continue

        if is_table_line(stripped):
            flush_paragraph()
            rows: list[list[str]] = []
            while index < len(lines) and is_table_line(lines[index].strip()):
                rows.append(split_table_row(lines[index]))
                index += 1
            flowables.append(render_table(rows, styles))
            flowables.append(Spacer(1, 8))
            continue

        if stripped.startswith("- "):
            flush_paragraph()
            while index < len(lines) and lines[index].strip().startswith("- "):
                item = lines[index].strip()[2:].strip()
                flowables.append(
                    Paragraph(inline_markup(item), styles["bullet"], bulletText="•")
                )
                index += 1
            flowables.append(Spacer(1, 5))
            continue

        if stripped.startswith("> "):
            flush_paragraph()
            quote_parts: list[str] = []
            while index < len(lines) and lines[index].strip().startswith("> "):
                quote_parts.append(lines[index].strip()[2:].strip())
                index += 1
            quote_text = " ".join(part for part in quote_parts if part)
            flowables.append(Paragraph(inline_markup(quote_text), styles["quote"]))
            continue

        if stripped.startswith("### "):
            flush_paragraph()
            flowables.append(Paragraph(inline_markup(stripped[4:]), styles["h3"]))
            index += 1
            continue

        if stripped.startswith("## "):
            flush_paragraph()
            flowables.append(Paragraph(inline_markup(stripped[3:]), styles["h2"]))
            index += 1
            continue

        if stripped.startswith("# "):
            flush_paragraph()
            flowables.append(Paragraph(inline_markup(stripped[2:]), styles["h1"]))
            index += 1
            continue

        paragraph.append(stripped)
        index += 1

    flush_paragraph()
    return flowables


def make_footer(document_id: str, title: str):
    def draw_footer(canvas, _doc) -> None:  # noqa: ANN001 - reportlab callback signature
        canvas.saveState()
        page_width, _page_height = LETTER
        canvas.setStrokeColor(colors.HexColor("#b0b0b0"))
        canvas.setLineWidth(0.5)
        canvas.line(LEFT_MARGIN, 0.78 * inch, page_width - RIGHT_MARGIN, 0.78 * inch)

        canvas.setFillColor(colors.HexColor("#7a1f1f"))
        canvas.setFont("Helvetica-Bold", 7.4)
        canvas.drawString(LEFT_MARGIN, 0.60 * inch, NOTICE)

        canvas.setFillColor(colors.HexColor("#555555"))
        canvas.setFont("Helvetica", 7.4)
        canvas.drawString(
            LEFT_MARGIN,
            0.46 * inch,
            f"{document_id} | {title} | Page {canvas.getPageNumber()}",
        )
        canvas.restoreState()

    return draw_footer


def build_pdf(parsed: ParsedDocument, out_path: Path, styles: dict[str, ParagraphStyle]) -> int:
    """Renders the document and returns the number of pages actually written."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    story: list[object] = []
    for page_index, page_markdown in enumerate(parsed.pages):
        if page_index > 0:
            story.append(PageBreak())
        story.extend(render_page(page_markdown, styles))

    doc = SimpleDocTemplate(
        str(out_path),
        pagesize=LETTER,
        leftMargin=LEFT_MARGIN,
        rightMargin=RIGHT_MARGIN,
        topMargin=TOP_MARGIN,
        bottomMargin=BOTTOM_MARGIN,
        title=parsed.title,
        author="SpaceCoord demo fixture generator",
        subject=NOTICE,
        creator="scripts/build_fixtures.py",
        invariant=1,
    )
    footer = make_footer(parsed.fixture.document_id, parsed.title)
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return doc.page


def verify_with_pypdf(path: Path, expected_pages: int) -> list[str]:
    problems: list[str] = []
    if PdfReader is None:
        return problems
    reader = PdfReader(str(path))
    if len(reader.pages) != expected_pages:
        problems.append(
            f"{path.name}: {len(reader.pages)} physical pages, expected {expected_pages}"
        )
    for number, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        if NOTICE not in text:
            problems.append(f"{path.name}: page {number} is missing the fictional-material notice")
        if len(text.strip()) < 40:
            problems.append(f"{path.name}: page {number} has almost no extractable text")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", default=str(DEFAULT_SOURCE_DIR))
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    parser.add_argument("--no-verify", action="store_true", help="skip pypdf verification")
    args = parser.parse_args()

    source_dir = Path(args.source_dir)
    out_dir = Path(args.out_dir)

    # rl_config.invariant fixes the PDF creation date and document id, so repeated runs produce
    # byte-identical files and the manifest hashes stay stable.
    rl_config.invariant = 1

    styles = build_styles()
    problems: list[str] = []
    manifest_docs: list[dict[str, object]] = []
    total_pages = 0

    for fixture in FIXTURES:
        source_path = source_dir / fixture.source
        if not source_path.exists():
            problems.append(f"missing fixture source: {source_path}")
            continue
        parsed = parse_markdown(source_path, fixture)
        out_path = out_dir / fixture.output
        pages_written = build_pdf(parsed, out_path, styles)
        expected_pages = len(parsed.pages)
        if pages_written != expected_pages:
            problems.append(
                f"{fixture.output}: wrote {pages_written} pages but the Markdown defines "
                f"{expected_pages}; a page overflowed — shorten the page content"
            )
        if not args.no_verify:
            problems.extend(verify_with_pypdf(out_path, expected_pages))

        digest = hashlib.sha256(out_path.read_bytes()).hexdigest()
        byte_size = out_path.stat().st_size
        total_pages += expected_pages
        manifest_docs.append(
            {
                "document_id": fixture.document_id,
                "title": parsed.title,
                "pdf": f"demo-fixtures/pdf/{fixture.output}",
                "source_markdown": f"demo-fixtures/{fixture.source}",
                "pages": expected_pages,
                "byte_size": byte_size,
                "sha256": digest,
                "fictional": True,
                "withheld_until_requested": fixture.withheld,
                "notice": NOTICE,
            }
        )
        print(
            f"built  {fixture.output:<42} pages={expected_pages}  bytes={byte_size:<6} "
            f"sha256={digest[:12]}…  doc_id={fixture.document_id}"
            + ("  [withheld until requested]" if fixture.withheld else "")
        )
        for page_number, page_text in enumerate(parsed.pages, start=1):
            chars = len(" ".join(page_text.split()))
            print(f"         page {page_number}: {chars} characters of source text")

    manifest = {
        "generated_by": "scripts/build_fixtures.py",
        "notice": NOTICE,
        "fictional": True,
        "page_anchoring": "1-based physical page index; one '## PAGE N' section == one PDF page",
        "documents": manifest_docs,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"manifest  {out_dir / 'manifest.json'}")

    if problems:
        print("\nFAILED:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1

    verifier = "pypdf" if (PdfReader is not None and not args.no_verify) else "none"
    print(f"\nOK  {len(manifest_docs)} PDFs, {total_pages} pages, notice on every page (verifier: {verifier})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
