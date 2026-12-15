"""Cached, resumable ClinicalTrials.gov API v2 client, and the registry index builder.

Every response is kept in ``data/cache/ctgov.sqlite``, so an interrupted run
picks up where it stopped and a re-run makes no requests for data it already
has. Requests are throttled to about 46 a minute.

``index``   every interventional drug/biological trial, fetched one
            registration year at a time (~230 pages), compacted to
            ``data/registry-index.jsonl.gz`` for ``backend/app/ml/registry.py``.
``records`` the protocol modules of chosen trials (for snapshots), one cache
            row per trial.
"""
from __future__ import annotations

import argparse
import gzip
import json
import sqlite3
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

from .contract import load_module

API = "https://clinicaltrials.gov/api/v2/studies"
USER_AGENT = "ValoreaX-Research"
MIN_INTERVAL = 1.3
SNAPSHOT_FIELDS = ("IdentificationModule,StatusModule,SponsorCollaboratorsModule,"
                   "DescriptionModule,ConditionsModule,DesignModule,ArmsInterventionsModule,"
                   "OutcomesModule,EligibilityModule,ContactsLocationsModule,OversightModule")
DRUG_TRIALS = ("AREA[StudyType]INTERVENTIONAL AND "
               "AREA[InterventionType](DRUG OR BIOLOGICAL)")


def _now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class Client:
    def __init__(self, cache: Path, *, user_agent: str = USER_AGENT, session=None):
        cache.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(cache)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS pages (key TEXT PRIMARY KEY, fetched_at TEXT, body BLOB);
            CREATE TABLE IF NOT EXISTS records (nct TEXT, fields TEXT, retrieved_at TEXT,
                                                body BLOB, PRIMARY KEY (nct, fields));
        """)
        self.user_agent = user_agent
        self._session = session
        self._last = 0.0
        self.requests = 0

    @property
    def session(self):
        if self._session is None:
            import requests
            self._session = requests.Session()
            self._session.headers["User-Agent"] = self.user_agent
        return self._session

    def get(self, params: dict) -> dict:
        for attempt in range(8):
            wait = self._last + MIN_INTERVAL - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            self._last = time.monotonic()
            try:
                resp = self.session.get(API, params=params, timeout=120)
            except OSError as exc:  # connection resets: back off and retry
                print(f"network error ({exc}); retrying", file=sys.stderr)
                time.sleep(min(120, 5 * 2 ** attempt))
                continue
            self.requests += 1
            if resp.status_code == 429 or resp.status_code >= 500:
                time.sleep(min(120, 5 * 2 ** attempt))
                continue
            resp.raise_for_status()
            return resp.json()
        raise RuntimeError("ClinicalTrials.gov kept refusing the request; re-run to resume.")

    # --- paged queries, cached per page
    def pages(self, key: str, params: dict):
        token, number = None, 0
        while True:
            page_key = f"{key}#{number}"
            row = self.db.execute("SELECT body FROM pages WHERE key = ?", (page_key,)).fetchone()
            if row:
                page = json.loads(gzip.decompress(row[0]))
            else:
                page = self.get({**params, **({"pageToken": token} if token else {})})
                self.db.execute("INSERT OR REPLACE INTO pages VALUES (?, ?, ?)",
                                (page_key, _now(), gzip.compress(json.dumps(page).encode())))
                self.db.commit()
            yield page
            token = page.get("nextPageToken")
            if not token:
                return
            number += 1

    # --- individual records, cached per trial
    def records(self, ncts: list[str], fields: str = SNAPSHOT_FIELDS, batch: int = 100) -> dict:
        found, missing = {}, []
        for nct in sorted(set(ncts)):
            row = self.db.execute("SELECT retrieved_at, body FROM records WHERE nct = ? AND fields = ?",
                                  (nct, fields)).fetchone()
            if row:
                found[nct] = {"retrieved_at": row[0], "study": json.loads(gzip.decompress(row[1]))}
            else:
                missing.append(nct)
        for start in range(0, len(missing), batch):
            chunk = missing[start:start + batch]
            retrieved_at = _now()
            page = self.get({"filter.ids": ",".join(chunk), "fields": fields,
                             "pageSize": len(chunk), "format": "json"})
            for study in page.get("studies", []):
                nct = study["protocolSection"]["identificationModule"]["nctId"]
                self.db.execute("INSERT OR REPLACE INTO records VALUES (?, ?, ?, ?)",
                                (nct, fields, retrieved_at,
                                 gzip.compress(json.dumps(study).encode())))
                found[nct] = {"retrieved_at": retrieved_at, "study": study}
            self.db.commit()
            print(f"records {min(start + batch, len(missing))}/{len(missing)} fetched "
                  f"({len(ncts) - len(missing)} cached)", file=sys.stderr, flush=True)
        return found


def build_index(client: Client, output: Path, first_year: int = 1997,
                last_year: int | None = None) -> dict:
    """Every interventional drug/biological trial, one registration year at a time.

    Cached pages make this resumable. The current year is always re-fetched
    because it is still growing.
    """
    registry = load_module("registry")
    last_year = last_year or datetime.now(UTC).year
    records, per_year = {}, {}
    for year in range(first_year, last_year + 1):
        params = {"filter.advanced": f"{DRUG_TRIALS} AND AREA[StudyFirstSubmitDate]"
                                     f"RANGE[{year}-01-01,{year}-12-31]",
                  "fields": registry.INDEX_FIELDS, "pageSize": 1000, "format": "json",
                  "countTotal": "true"}
        key = f"index:{year}"
        if year == last_year:
            client.db.execute("DELETE FROM pages WHERE key LIKE ?", (key + "#%",))
        count = 0
        for page in client.pages(key, params):
            for study in page.get("studies", []):
                rec = registry.compact(study)
                if rec["nct"]:
                    records[rec["nct"]] = rec
                    count += 1
        per_year[year] = count
        print(f"index {year}: {count} trials ({len(records)} total)", file=sys.stderr, flush=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    built_at = _now()
    registry.RegistryIndex.write(output, sorted(records.values(), key=lambda r: r["nct"]), built_at)
    summary = {"built_at": built_at, "trials": len(records), "per_year": per_year,
               "query": DRUG_TRIALS, "requests_made": client.requests}
    output.with_name(output.name + ".manifest.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps({k: v for k, v in summary.items() if k != "per_year"}), file=sys.stderr)
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cache", default="data/cache/ctgov.sqlite")
    sub = parser.add_subparsers(dest="command", required=True)
    i = sub.add_parser("index")
    i.add_argument("--output", default="data/registry-index.jsonl.gz")
    i.add_argument("--first-year", type=int, default=1997)
    args = parser.parse_args(argv)
    client = Client(Path(args.cache))
    if args.command == "index":
        build_index(client, Path(args.output), args.first_year)


if __name__ == "__main__":
    main()
