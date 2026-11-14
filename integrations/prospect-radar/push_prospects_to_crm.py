"""Send companies found by the JAXGO radar (or any other agent) to the CRM.

Standard library only.

One or more files:

    python push_prospects_to_crm.py radar-2026-11-14.json --key-file C:\\Users\\me\\.crm\\jaxgo-radar.key

An inbox folder, for a scheduled task: every *.json / *.csv in the folder is
sent, and a file the CRM accepted is moved to <inbox>/sent/. A file that could
not be delivered (no network, CRM unavailable) stays in place for the next run.

    python push_prospects_to_crm.py --inbox D:\\radar\\inbox --key-file ...

Files: a JSON list, {"items": [...]}, or CSV with a header row (comma or
semicolon, Russian or English column names). The format is described in
README.md next to this script.

The key is read from CRM_INTEGRATION_KEY or --key-file and never printed.
Sending the same file twice is safe: the CRM recognises known companies.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_URL = "https://crm.oasis.com.ru/api"
BATCH_SIZE = 200
TIMEOUT_SECONDS = 120
SUFFIXES = {".json", ".csv"}


class DeliveryError(RuntimeError):
    """The CRM could not be reached or refused the request as a whole."""


def load_items(path: Path) -> list:
    text = path.read_text(encoding="utf-8-sig")

    if path.suffix.lower() == ".csv":
        sample = text.split("\n", 1)[0]
        delimiter = ";" if sample.count(";") > sample.count(",") else ","
        return [
            {key: value for key, value in row.items() if key}
            for row in csv.DictReader(io.StringIO(text), delimiter=delimiter)
            if any((value or "").strip() for value in row.values())
        ]

    data = json.loads(text)
    items = data.get("items") if isinstance(data, dict) and "items" in data else data

    if isinstance(items, dict):
        items = [items]

    if not isinstance(items, list):
        raise ValueError(f'{path}: expected a list of companies or {{"items": [...]}}')

    return items


def read_key(key_file: str | None) -> str:
    if key_file:
        key = Path(key_file).read_text(encoding="utf-8").strip()
    else:
        key = os.environ.get("CRM_INTEGRATION_KEY", "").strip()

    if not key:
        raise ValueError("Integration key is missing: set CRM_INTEGRATION_KEY or pass --key-file")

    return key


def post_batch(url: str, key: str, items: list) -> dict:
    request = urllib.request.Request(
        f"{url.rstrip('/')}/intake/prospects",
        data=json.dumps({"items": items}, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "X-Integration-Key": key,
            "User-Agent": "crm-prospect-push/1.0",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")[:500]
        raise DeliveryError(f"CRM answered HTTP {error.code}: {body}") from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise DeliveryError(f"CRM is unreachable: {error}") from error


def send_file(path: Path, url: str, key: str) -> dict:
    items = load_items(path)
    totals = {"received": len(items), "created": 0, "updated": 0, "skipped": 0, "review": 0, "rejected": 0}

    for start in range(0, len(items), BATCH_SIZE):
        result = post_batch(url, key, items[start : start + BATCH_SIZE])
        totals["created"] += result.get("created", 0)
        totals["updated"] += result.get("updated", 0)
        totals["skipped"] += result.get("skipped", 0)
        totals["review"] += result.get("sentToReview", 0)
        errors = result.get("errors", [])
        totals["rejected"] += len(errors)

        for error in errors[:5]:
            print(f"  {path.name}: row {start + error.get('index', 0) + 1} rejected: {error.get('error')}")

    return totals


def report(path: Path, totals: dict) -> None:
    print(
        f"{path.name}: received {totals['received']}, new {totals['created']} "
        f"(to review {totals['review']}), filled in {totals['updated']}, "
        f"unchanged {totals['skipped']}, rejected {totals['rejected']}"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Send found companies to the CRM")
    parser.add_argument("files", nargs="*", help="JSON or CSV files")
    parser.add_argument("--inbox", help="folder to send every *.json / *.csv from; sent files go to <inbox>/sent")
    parser.add_argument("--url", default=os.environ.get("CRM_API_URL", DEFAULT_URL))
    parser.add_argument("--key-file", help="file that contains the integration key")
    parser.add_argument("--dry-run", action="store_true", help="read the files and report, send nothing")
    args = parser.parse_args()

    inbox = Path(args.inbox) if args.inbox else None
    paths = [Path(name) for name in args.files]

    if inbox:
        if not inbox.is_dir():
            print(f"Inbox folder not found: {inbox}", file=sys.stderr)
            return 2

        paths += sorted(path for path in inbox.iterdir() if path.is_file() and path.suffix.lower() in SUFFIXES)

    if not paths:
        print("Nothing to send")
        return 0

    if args.dry_run:
        status = 0

        for path in paths:
            try:
                print(f"{path.name}: {len(load_items(path))} companies")
            except (OSError, ValueError, json.JSONDecodeError, csv.Error) as error:
                print(f"{path.name}: cannot read: {error}", file=sys.stderr)
                status = 2

        return status

    try:
        key = read_key(args.key_file)
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 2

    status = 0

    for path in paths:
        try:
            totals = send_file(path, args.url, key)
        except (OSError, ValueError, json.JSONDecodeError, csv.Error) as error:
            print(f"{path.name}: cannot read: {error}", file=sys.stderr)
            status = max(status, 2)
            continue
        except DeliveryError as error:
            # The file stays where it is and is retried next time.
            print(f"{path.name}: not delivered: {error}", file=sys.stderr)
            return 1

        report(path, totals)

        if totals["rejected"]:
            status = max(status, 3)

        if inbox and path.parent == inbox:
            sent = inbox / "sent"
            sent.mkdir(exist_ok=True)
            path.replace(sent / f"{time.strftime('%Y%m%d-%H%M%S')}_{path.name}")

    return status


if __name__ == "__main__":
    sys.exit(main())
