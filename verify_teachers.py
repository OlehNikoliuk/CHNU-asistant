#!/usr/bin/env python3
"""Audit teacher records against institute department staff pages."""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parent
KB_PATH = ROOT / "knowledge_base.json"
DIRECTORY_PATH = ROOT / "teachers_directory.json"
SCHEDULE_PATH = ROOT / "schedule_2026.json"
CRAWLER_PATH = ROOT / "services" / "liveCrawler.js"
REPORT_PATH = ROOT / "teachers_audit_report.txt"
STRUCTURE_URL = "https://ptcsi.chnu.edu.ua/pro-instytut/kafedry/"

FALLBACK_DEPARTMENTS = {
    "radiotech.chnu.edu.ua": "Кафедра радіотехніки та інформаційної безпеки",
    "corropt.chnu.edu.ua": "Кафедра кореляційної оптики",
    "cpmot.chnu.edu.ua": "Кафедра поліграфічних, мультимедійних та оптичних технологій",
    "energy.chnu.edu.ua": "Кафедра електроніки і енергетики",
    "kkn.chnu.edu.ua": "Кафедра комп'ютерних наук",
    "csn.chnu.edu.ua": "Кафедра комп'ютерних систем та мереж",
    "mpuik.chnu.edu.ua": "Кафедра математичних проблем управління і кібернетики",
    "pzks.chnu.edu.ua": "Кафедра програмного забезпечення комп'ютерних систем",
    "itcp.chnu.edu.ua": "Кафедра інформаційних технологій та комп'ютерної фізики",
    "generalp.chnu.edu.ua": "Кафедра професійної та технологічної освіти і загальної фізики",
    "termo.chnu.edu.ua": "Кафедра термоелектрики та медичної фізики",
}

ACRONYM_FIXES = {
    "наукова академія": "НАН України",
    "національна академія наук україни": "НАН України",
}

ROLE_TERMS = (
    "завідувач кафедри",
    "старший викладач",
    "доцент",
    "професор",
    "асистент",
    "викладач",
)

DEGREE_PATTERNS = (
    (re.compile(r"(доктор|д-р)\s*(фіз(?:ико)?[\s.-]*мат(?:ематичних)?|ф[\s.-]*м)[\s-]*наук"), "доктор фіз.-мат. наук"),
    (re.compile(r"(кандидат|канд\.)\s*(фіз(?:ико)?[\s.-]*мат(?:ематичних)?|ф[\s.-]*м)[\s-]*наук"), "кандидат фіз.-мат. наук"),
    (re.compile(r"(доктор|д-р)\s*технічних\s*наук"), "доктор технічних наук"),
    (re.compile(r"(кандидат|канд\.)\s*технічних\s*наук"), "кандидат технічних наук"),
    (re.compile(r"(доктор|д-р)\s*наук"), "доктор наук"),
    (re.compile(r"(кандидат|канд\.)\s*наук"), "кандидат наук"),
)

TITLE_PREFIX = re.compile(
    r"\b(?:асистент|ас\.?|доцент|доц\.?|професор|проф\.?|викладач|викл\.?|"
    r"старший\s+викладач|ст\.?\s*викл\.?|каф\.?)\b",
    re.IGNORECASE,
)
NAME_WORD = re.compile(r"[a-zа-яіїєґ]+", re.IGNORECASE)
GENERIC_SCHEDULE_LABELS = {
    "кафедра",
    "кафедри",
    "каф",
    "викладачі",
    "викладач",
    "невідомо",
}


@dataclass(frozen=True)
class Identity:
    surname: str
    initials: str


@dataclass
class TeacherRecord:
    key: str
    data: dict[str, Any]
    source: str
    path: str

    @property
    def identities(self) -> list[Identity]:
        values = [self.key, self.data.get("fullName", "")]
        aliases = self.data.get("aliases", [])
        if isinstance(aliases, list):
            values.extend(alias for alias in aliases if isinstance(alias, str))
        identities: list[Identity] = []
        for value in values:
            if not isinstance(value, str):
                continue
            for name in re.split(r"\s*/\s*|\s*;\s*", value):
                identity = identity_from(name)
                if identity and identity not in identities:
                    identities.append(identity)
        specific_surnames = {identity.surname for identity in identities if identity.initials}
        return [
            identity
            for identity in identities
            if identity.initials or identity.surname not in specific_surnames
        ]


@dataclass
class PageResult:
    url: str
    final_url: str
    status: str
    title: str
    text: str
    anchors: list[tuple[str, str]]


class VisiblePageParser(HTMLParser):
    ignored_tags = {"script", "style", "noscript", "svg", "nav", "header", "footer"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.ignored_depth = 0
        self.text_parts: list[str] = []
        self.title_parts: list[str] = []
        self.in_title = False
        self.anchor_stack: list[tuple[str, list[str]]] = []
        self.anchors: list[tuple[str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attrs_dict = dict(attrs)
        if tag in self.ignored_tags:
            self.ignored_depth += 1
        if tag == "title" and not self.ignored_depth:
            self.in_title = True
        if tag == "a" and not self.ignored_depth:
            self.anchor_stack.append((attrs_dict.get("href") or "", []))
        if tag == "img" and not self.ignored_depth and attrs_dict.get("alt"):
            self.handle_data(attrs_dict["alt"] or "")

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self.in_title = False
        if tag == "a" and self.anchor_stack:
            href, parts = self.anchor_stack.pop()
            label = clean_space(" ".join(parts))
            if label or href:
                self.anchors.append((href, label))
        if tag in self.ignored_tags and self.ignored_depth:
            self.ignored_depth -= 1

    def handle_data(self, data: str) -> None:
        if self.ignored_depth:
            return
        text = clean_space(data)
        if not text:
            return
        self.text_parts.append(text)
        if self.in_title:
            self.title_parts.append(text)
        for _, parts in self.anchor_stack:
            parts.append(text)


def clean_space(value: str) -> str:
    return re.sub(r"\s+", " ", value or "").strip()


def normalize_text(value: str) -> str:
    value = value.casefold().replace("’", "'").replace("ʼ", "'")
    return clean_space(re.sub(r"[^a-zа-яіїєґ0-9]+", " ", value))


def identity_from(value: Any) -> Identity | None:
    if not isinstance(value, str):
        return None
    cleaned = TITLE_PREFIX.sub(" ", value)
    words = NAME_WORD.findall(cleaned.casefold())
    words = [word for word in words if word not in {"кандидат", "доктор", "наук"}]
    if not words or words[0] in GENERIC_SCHEDULE_LABELS:
        return None
    initials = "".join(word[0] for word in words[1:3] if word)
    return Identity(words[0], initials)


def same_person(left: Identity, right: Identity) -> bool:
    if left.surname != right.surname:
        return False
    return not left.initials or not right.initials or left.initials == right.initials


def load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8-sig") as file:
        return json.load(file)


def collect_kb_records(data: Any) -> list[TeacherRecord]:
    records: list[TeacherRecord] = []
    teachers = data.get("teachers", {}) if isinstance(data, dict) else {}
    if isinstance(teachers, dict):
        for key, value in teachers.items():
            if isinstance(value, dict) and (value.get("fullName") or value.get("bio") or value.get("department")):
                records.append(TeacherRecord(str(key), value, "knowledge_base.json", f"/teachers/{key}"))
    elif isinstance(teachers, list):
        for index, entry in enumerate(teachers):
            if not isinstance(entry, dict):
                continue
            nested = entry.get("teachers")
            if isinstance(nested, dict):
                for key, value in nested.items():
                    if isinstance(value, dict):
                        records.append(
                            TeacherRecord(str(key), value, "knowledge_base.json", f"/teachers/{index}/teachers/{key}")
                        )
            elif entry.get("fullName"):
                name = str(entry["fullName"])
                records.append(TeacherRecord(name, entry, "knowledge_base.json", f"/teachers/{index}"))
    return records


def collect_directory_records(data: Any) -> list[TeacherRecord]:
    if not isinstance(data, dict):
        return []
    return [
        TeacherRecord(str(key), value, "teachers_directory.json", f"/{key}")
        for key, value in data.items()
        if isinstance(value, dict)
    ]


def extract_staff_urls(source: str) -> list[str]:
    match = re.search(r"const\s+DEPARTMENT_STAFF_URLS\s*=\s*\[(.*?)\];", source, re.DOTALL)
    if not match:
        raise ValueError("DEPARTMENT_STAFF_URLS was not found in services/liveCrawler.js")
    return list(dict.fromkeys(re.findall(r"""['"](https?://[^'"]+)['"]""", match.group(1))))


def fetch_page(url: str, timeout: float) -> PageResult:
    request = Request(
        url,
        headers={"User-Agent": "CHNU-Teacher-Audit/1.0 (+public staff directory verification)"},
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            body = response.read(3_000_000)
            charset = response.headers.get_content_charset() or "utf-8"
            try:
                html = body.decode(charset, errors="replace")
            except LookupError:
                html = body.decode("utf-8", errors="replace")
            parser = VisiblePageParser()
            parser.feed(html)
            return PageResult(
                url=url,
                final_url=response.geturl(),
                status=f"HTTP {response.status}",
                title=clean_space(" ".join(parser.title_parts)),
                text=clean_space(" ".join(parser.text_parts)),
                anchors=parser.anchors,
            )
    except HTTPError as error:
        status = f"HTTP {error.code}"
    except (TimeoutError, URLError, OSError) as error:
        status = f"ERROR {error}"
    return PageResult(url, url, status, "", "", [])


def extract_departments(structure_page: PageResult) -> dict[str, str]:
    result = dict(FALLBACK_DEPARTMENTS)
    for href, label in structure_page.anchors:
        absolute = urljoin(structure_page.final_url, href)
        host = urlparse(absolute).hostname or ""
        if host.endswith(".chnu.edu.ua") and "кафедр" in normalize_text(label):
            words = clean_space(label).split()
            midpoint = len(words) // 2
            if midpoint and len(words) % 2 == 0 and words[:midpoint] == words[midpoint:]:
                words = words[:midpoint]
            result[host] = clean_space(" ".join(words))
    return result


def identity_matches_text(identity: Identity, text: str) -> bool:
    words = normalize_text(text).split()
    for surname_index, word in enumerate(words):
        if word != identity.surname:
            continue
        if not identity.initials:
            return True
        following = words[surname_index + 1 : surname_index + 4]
        actual_initials = "".join(token[0] for token in following if token)
        if actual_initials.startswith(identity.initials):
            return True
    return False


def matching_anchor(record: TeacherRecord, page: PageResult) -> str | None:
    for _, label in page.anchors:
        if any(identity_matches_text(identity, label) for identity in record.identities):
            return label
    if any(identity_matches_text(identity, page.text) for identity in record.identities):
        for identity in record.identities:
            if identity.surname in normalize_text(page.text).split():
                start = normalize_text(page.text).find(identity.surname)
                return page.text[max(0, start - 100) : start + 500]
    return None


def record_strings(value: Any, path: str = "") -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = f"{path}/{key}"
            found.extend(record_strings(child, child_path))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            found.extend(record_strings(child, f"{path}/{index}"))
    elif isinstance(value, str):
        found.append((path or "/", value))
    return found


def record_claims(record: TeacherRecord) -> tuple[set[str], set[str]]:
    text = " ".join(
        str(record.data.get(field, ""))
        for field in ("position", "degree", "academic_degree", "academic_title", "info", "bio")
    ).casefold()
    roles = {role for role in ROLE_TERMS if role in text}
    degrees = {label for pattern, label in DEGREE_PATTERNS if pattern.search(text)}
    return roles, degrees


def page_claims(text: str) -> tuple[set[str], set[str]]:
    normalized = text.casefold()
    roles = {role for role in ROLE_TERMS if role in normalized}
    degrees = {label for pattern, label in DEGREE_PATTERNS if pattern.search(normalized)}
    return roles, degrees


def matching_records(record: TeacherRecord, candidates: list[TeacherRecord]) -> list[TeacherRecord]:
    return [
        candidate
        for candidate in candidates
        if any(same_person(left, right) for left in record.identities for right in candidate.identities)
    ]


def split_schedule_names(raw: str) -> list[str]:
    names = re.split(r"\s*/\s*|\s*;\s*", raw or "")
    return [name.strip() for name in names if name.strip()]


def collect_schedule_teachers(schedule: Any) -> dict[tuple[str, str], str]:
    people: dict[tuple[str, str], str] = {}
    if not isinstance(schedule, list):
        return people
    for item in schedule:
        if not isinstance(item, dict):
            continue
        candidates = item.get("teachers_list")
        raw_names = list(candidates) if isinstance(candidates, list) else []
        raw_names.extend(split_schedule_names(str(item.get("teacher", ""))))
        for raw in raw_names:
            identity = identity_from(raw)
            if identity:
                people.setdefault((identity.surname, identity.initials), raw)
    return people


def add_patch(
    patches: list[dict[str, Any]],
    path: str,
    old: Any,
    new: Any,
    evidence: str,
) -> None:
    if old == new:
        return
    if any(patch["path"] == path and patch["new"] == new for patch in patches):
        return
    patches.append({"path": path, "old": old, "new": new, "evidence": evidence})


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Compare teacher records with official CHNU institute pages.")
    parser.add_argument("--offline", action="store_true", help="Skip HTTP requests and report local-data findings only.")
    parser.add_argument("--timeout", type=float, default=12.0, help="Per-page HTTP timeout in seconds (default: 12).")
    parser.add_argument("--workers", type=int, default=4, help="Maximum concurrent page requests (default: 4).")
    args = parser.parse_args()

    try:
        kb = load_json(KB_PATH)
        directory_data = load_json(DIRECTORY_PATH)
        schedule = load_json(SCHEDULE_PATH)
        crawler_source = CRAWLER_PATH.read_text(encoding="utf-8")
    except (OSError, json.JSONDecodeError) as error:
        print(f"Input error: {error}", file=sys.stderr)
        return 2

    kb_records = collect_kb_records(kb)
    directory_records = collect_directory_records(directory_data)
    schedule_people = collect_schedule_teachers(schedule)
    staff_urls = extract_staff_urls(crawler_source)

    page_results: list[PageResult] = []
    sources = [STRUCTURE_URL, *staff_urls]
    if not args.offline:
        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
            futures = {executor.submit(fetch_page, url, args.timeout): url for url in sources}
            for future in as_completed(futures):
                page_results.append(future.result())
        page_results.sort(key=lambda result: sources.index(result.url))

    structure_page = next((page for page in page_results if page.url == STRUCTURE_URL), None)
    departments = extract_departments(structure_page) if structure_page else dict(FALLBACK_DEPARTMENTS)
    staff_pages = [page for page in page_results if page.url != STRUCTURE_URL]

    department_discrepancies: list[str] = []
    role_discrepancies: list[str] = []
    acronym_discrepancies: list[str] = []
    missing_kb: list[str] = []
    unverified: list[str] = []
    patches: list[dict[str, Any]] = []
    verified_department_by_identity: dict[tuple[str, str], tuple[str, str, str]] = {}

    for record in [*kb_records, *directory_records]:
        observed: list[tuple[str, str, str]] = []
        for page in staff_pages:
            anchor = matching_anchor(record, page)
            if not anchor:
                continue
            host = urlparse(page.final_url).hostname or urlparse(page.url).hostname or ""
            department = departments.get(host)
            if department:
                observed.append((department, page.final_url, anchor))
                for identity in record.identities:
                    verified_department_by_identity[(identity.surname, identity.initials)] = (
                        department,
                        page.final_url,
                        anchor,
                    )

        observed_departments = {normalize_text(department): department for department, _, _ in observed}
        record_department = str(record.data.get("department", "")).strip()
        expected_department = next(iter(observed_departments.values()), "")
        source_label = record.source

        if expected_department:
            source_url = next((url for dept, url, _ in observed if dept == expected_department), "")
            evidence = f"Official staff page {source_url}"
            if record_department and normalize_text(record_department) != normalize_text(expected_department):
                department_discrepancies.append(
                    f"{record.key} [{source_label}]: department «{record_department}»; "
                    f"official page says «{expected_department}» ({source_url})."
                )
                if record.source == "knowledge_base.json":
                    add_patch(patches, f"{record.path}/department", record.data.get("department"), expected_department, evidence)
            elif not record_department:
                department_discrepancies.append(
                    f"{record.key} [{source_label}]: department is missing; "
                    f"official page identifies «{expected_department}» ({source_url})."
                )
                if record.source == "knowledge_base.json":
                    add_patch(patches, f"{record.path}/department", None, expected_department, evidence)
        else:
            unverified.append(f"{record.key} [{source_label}]: no matching staff entry found in fetched pages.")
            if not record_department:
                department_discrepancies.append(
                    f"{record.key} [{source_label}]: department is missing; "
                    "the official page did not provide a verifiable match."
                )

        db_roles, db_degrees = record_claims(record)
        for department, source_url, anchor in observed:
            official_roles, official_degrees = page_claims(anchor)
            specific_roles = {"завідувач кафедри", "старший викладач", "доцент", "професор", "асистент"}
            db_specific_roles = db_roles & specific_roles
            official_specific_roles = official_roles & specific_roles
            if db_specific_roles and official_specific_roles and db_specific_roles.isdisjoint(official_specific_roles):
                role_discrepancies.append(
                    f"{record.key} [{source_label}]: database claims {', '.join(sorted(db_specific_roles))}; "
                    f"official profile says {', '.join(sorted(official_specific_roles))} ({source_url})."
                )
                if (
                    record.source == "knowledge_base.json"
                    and len(db_specific_roles) == 1
                    and len(official_specific_roles) == 1
                ):
                    add_patch(
                        patches,
                        f"{record.path}/position",
                        record.data.get("position"),
                        next(iter(official_specific_roles)),
                        f"Official staff page {source_url}",
                    )
                break
            if db_degrees and official_degrees and db_degrees.isdisjoint(official_degrees):
                role_discrepancies.append(
                    f"{record.key} [{source_label}]: database claims {', '.join(sorted(db_degrees))}; "
                    f"official profile says {', '.join(sorted(official_degrees))} ({source_url})."
                )
                break

    kb_identities = [identity for record in kb_records for identity in record.identities]
    directory_by_identity = [
        (identity, record) for record in directory_records for identity in record.identities
    ]
    for (surname, initials), display_name in schedule_people.items():
        person = Identity(surname, initials)
        if any(same_person(person, candidate) for candidate in kb_identities):
            continue
        directory_match = next(
            (
                record
                for identity, record in directory_by_identity
                if same_person(person, identity)
            ),
            None,
        )
        name_label = display_name
        missing_kb.append(
            f"{name_label}: appears in schedule_2026.json but not in knowledge_base.json"
            + (f"; found in teachers_directory.json as «{directory_match.key}»." if directory_match else ".")
        )
        verified = verified_department_by_identity.get((surname, initials))
        if directory_match and verified:
            new_record = {
                field: directory_match.data[field]
                for field in ("fullName", "department", "position", "info", "source_url")
                if directory_match.data.get(field)
            }
            add_patch(
                patches,
                f"/teachers/0/teachers/{directory_match.key}",
                None,
                new_record,
                f"Matched official page {verified[1]}",
            )

    for path, value in record_strings(kb):
        for incorrect, replacement in ACRONYM_FIXES.items():
            if incorrect in value.casefold():
                acronym_discrepancies.append(f"{path}: suspicious phrase {incorrect!r} in {value!r}.")
                corrected = re.sub(re.escape(incorrect), replacement, value, flags=re.IGNORECASE)
                add_patch(patches, path, value, corrected, "Approved acronym normalization rule.")

    for path, value in record_strings(directory_data):
        for incorrect in ACRONYM_FIXES:
            if incorrect in value.casefold():
                acronym_discrepancies.append(f"teachers_directory.json{path}: suspicious phrase {incorrect!r} in {value!r}.")

    department_discrepancies = list(dict.fromkeys(department_discrepancies))
    role_discrepancies = list(dict.fromkeys(role_discrepancies))
    acronym_discrepancies = list(dict.fromkeys(acronym_discrepancies))
    unverified = list(dict.fromkeys(unverified))

    fetch_summary = [
        f"- {page.status}: {page.url}" + (f" -> {page.final_url}" if page.final_url != page.url else "")
        for page in page_results
    ] or ["- Offline mode: no pages fetched."]
    kb_missing_dept = sum(not str(record.data.get("department", "")).strip() for record in kb_records)
    directory_missing_dept = sum(not str(record.data.get("department", "")).strip() for record in directory_records)

    sections = [
        "CHNU Assistant — teacher data audit",
        f"Generated: {time.strftime('%Y-%m-%d %H:%M:%S UTC', time.gmtime())}",
        "",
        "INPUT COVERAGE",
        f"- knowledge_base.json teacher records: {len(kb_records)} (missing department fields: {kb_missing_dept})",
        f"- teachers_directory.json teacher records: {len(directory_records)} (missing department fields: {directory_missing_dept})",
        f"- Unique schedule teacher identities: {len(schedule_people)}",
        f"- Staff listing pages: {len(staff_urls)}; pages fetched including institute structure: {len(page_results)}",
        "",
        "OFFICIAL PAGE FETCH RESULTS",
        *fetch_summary,
        "",
        "DEPARTMENT MISMATCHES OR MISSING AFFILIATIONS",
        *((f"- {item}" for item in department_discrepancies) if department_discrepancies else ["- None confirmed."]),
        "",
        "POSITION / ACADEMIC-DEGREE CONFLICTS",
        *((f"- {item}" for item in role_discrepancies) if role_discrepancies else ["- None confirmed."]),
        "",
        "SUSPICIOUS ABBREVIATIONS",
        *((f"- {item}" for item in acronym_discrepancies) if acronym_discrepancies else ["- None found."]),
        "",
        "SCHEDULE TEACHERS MISSING FROM KNOWLEDGE_BASE.JSON",
        *((f"- {item}" for item in missing_kb) if missing_kb else ["- None found."]),
        "",
        "NOT VERIFIED ON FETCHED STAFF LISTINGS",
        *((f"- {item}" for item in unverified) if unverified else ["- All knowledge-base teachers matched a fetched listing."]),
        "",
        "PROPOSED KNOWLEDGE_BASE.JSON PATCH (JSON change list; not applied)",
        json.dumps(patches, ensure_ascii=False, indent=2) if patches else "[]",
        "",
        "Notes:",
        "- A teacher absent from a fetched listing is marked unverified, not automatically incorrect.",
        "- Role/degree conflicts are reported only when both the database and matched official profile state explicit, different values.",
        "- Proposed changes are limited to confirmed department data, missing schedule teachers with a directory match, and the listed acronym corrections.",
    ]
    report = "\n".join(sections) + "\n"
    REPORT_PATH.write_text(report, encoding="utf-8")
    print(report, end="")
    print(f"\nReport saved to: {REPORT_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
