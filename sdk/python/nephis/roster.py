"""
RFC 4180 CSV roster parser and validator for `nephisctl cohort import-csv`.
"""

from __future__ import annotations

import csv
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

_EMAIL_RE = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$")
_STUDENT_ID_RE = re.compile(r"^[A-Za-z0-9._:@/-]{1,128}$")


def parse_cohort_roster_csv(
    csv_path: str | Path,
    *,
    lab_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Parse an RFC 4180 CSV roster with strict email & student_id validation and
    duplicate detection.

    Accepted header aliases (case-insensitive):
    - email: `email`, `student_email`
    - student_id: `student_id`, `external_id`, `id`
    - name (optional): `name`, `full_name`, `student_name`
    - section (optional): `section`, `group`, `cohort`
    """
    path = Path(csv_path)
    if not path.is_file():
        raise FileNotFoundError(f"Roster CSV file not found: {csv_path}")

    students: List[Dict[str, str]] = []
    errors: List[Dict[str, Any]] = []
    duplicates: List[Dict[str, Any]] = []

    seen_emails: Dict[str, int] = {}
    seen_ids: Dict[str, int] = {}
    total_rows = 0

    with path.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        if not reader.fieldnames:
            raise ValueError("CSV file is empty or missing a header row")

        normalized_headers = {h.strip().lower(): h for h in reader.fieldnames if h is not None}

        def _pick(row: Dict[str, Any], *aliases: str) -> str:
            for alias in aliases:
                orig = normalized_headers.get(alias)
                if orig is not None and row.get(orig) is not None:
                    val = str(row[orig]).strip()
                    if val:
                        return val
            return ""

        has_email_col = any(a in normalized_headers for a in ("email", "student_email"))
        has_id_col = any(a in normalized_headers for a in ("student_id", "external_id", "id"))
        if not has_email_col or not has_id_col:
            raise ValueError(
                "CSV header must include 'email' (or 'student_email') and 'student_id' (or 'external_id')"
            )

        for row_num, raw_row in enumerate(reader, start=2):
            # Skip completely blank lines
            if not any(str(v or "").strip() for v in raw_row.values()):
                continue
            total_rows += 1
            email = _pick(raw_row, "email", "student_email").lower()
            student_id = _pick(raw_row, "student_id", "external_id", "id")
            name = _pick(raw_row, "name", "full_name", "student_name")
            section = _pick(raw_row, "section", "group", "cohort")

            row_errs: List[str] = []
            if not email or not _EMAIL_RE.match(email):
                row_errs.append(f"invalid email {email!r}")
            if not student_id or not _STUDENT_ID_RE.match(student_id):
                row_errs.append(f"invalid student_id {student_id!r}")

            if row_errs:
                errors.append(
                    {
                        "row": row_num,
                        "email": email,
                        "student_id": student_id,
                        "reasons": row_errs,
                    }
                )
                continue

            dup_reasons: List[str] = []
            if email in seen_emails:
                dup_reasons.append(f"duplicate email (first seen on row {seen_emails[email]})")
            if student_id in seen_ids:
                dup_reasons.append(f"duplicate student_id (first seen on row {seen_ids[student_id]})")

            if dup_reasons:
                duplicates.append(
                    {
                        "row": row_num,
                        "email": email,
                        "student_id": student_id,
                        "reasons": dup_reasons,
                    }
                )
                continue

            seen_emails[email] = row_num
            seen_ids[student_id] = row_num
            entry: Dict[str, str] = {
                "student_id": student_id,
                "email": email,
            }
            if name:
                entry["name"] = name
            if section:
                entry["section"] = section
            students.append(entry)

    return {
        "file": str(path),
        "lab_id": lab_id,
        "total_rows": total_rows,
        "valid_count": len(students),
        "invalid_count": len(errors),
        "duplicate_count": len(duplicates),
        "students": students,
        "errors": errors,
        "duplicates": duplicates,
    }


def format_roster_table(report: Dict[str, Any]) -> str:
    """Format a parsed cohort roster summary as a clean plain-text table."""
    lines: List[str] = []
    lab_part = f" | lab_id={report['lab_id']}" if report.get("lab_id") else ""
    dry_part = " [DRY-RUN]" if report.get("dry_run") else ""
    lines.append(
        f"Cohort Roster Import{dry_part}{lab_part}: "
        f"{report['valid_count']} valid, {report['invalid_count']} invalid, "
        f"{report['duplicate_count']} duplicate (of {report['total_rows']} rows)"
    )
    if report["students"]:
        id_w = max(len("STUDENT_ID"), *(len(s["student_id"]) for s in report["students"]))
        em_w = max(len("EMAIL"), *(len(s["email"]) for s in report["students"]))
        nm_w = max(len("NAME"), *(len(s.get("name", "")) for s in report["students"]))
        lines.append(f"{'STUDENT_ID':<{id_w}}  {'EMAIL':<{em_w}}  {'NAME':<{nm_w}}")
        lines.append(f"{'-' * id_w}  {'-' * em_w}  {'-' * nm_w}")
        for s in report["students"]:
            lines.append(f"{s['student_id']:<{id_w}}  {s['email']:<{em_w}}  {s.get('name', ''):<{nm_w}}")
    if report["errors"]:
        lines.append("\nValidation Errors:")
        for err in report["errors"]:
            lines.append(f"  row {err['row']}: {'; '.join(err['reasons'])}")
    if report["duplicates"]:
        lines.append("\nDuplicates Skipped:")
        for dup in report["duplicates"]:
            lines.append(f"  row {dup['row']}: {'; '.join(dup['reasons'])}")
    return "\n".join(lines)
