"""A compact, local index of the ClinicalTrials.gov registry, shared by training and serving.

The data pipeline builds the index (``data-pipeline/importers/ctgov.py``); this
module only reads it. It is stdlib-only so the pipeline can load it by file
path without the Flask app.

It answers three questions:

* **Is this the same product?** Intervention names, code names and brand
  names are joined into alias groups by union-find over the registry itself:
  names listed together in one single-product intervention entry, in at least
  two trials, are aliases. ClinicalTrials.gov's intervention MeSH codes join in
  too when a trial has a single product.
* **Is this the same indication?** Shared condition MeSH codes, or a shared
  MeSH ancestor specific enough to mean something, or word overlap.
* **What was known about this programme on a date?** Counts of earlier trials
  of the same product and sponsor, registered strictly before that date.
  These are the point-in-time ``context`` features. The index is a current
  copy, so a trial's registration date is reliable but later edits to its
  phase or interventions are not undone.
"""
from __future__ import annotations

import gzip
import json
import math
import re
from bisect import bisect_left
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from itertools import combinations
from pathlib import Path

INDEX_VERSION = 1
SERVING_VERSION = 1
CONTEXT_VERSION = 2
PHASE_RANK = {"EARLY_PHASE1": 0, "PHASE1": 1, "PHASE2": 2, "PHASE3": 3, "PHASE4": 4}
# Words that name a comparator, vehicle, dose or formulation rather than a product.
NON_PRODUCT = {
    "placebo", "saline", "vehicle", "sham", "standard", "care", "soc", "best", "supportive",
    "matching", "control", "usual", "tablet", "tablets", "capsule", "capsules", "injection",
    "oral", "dose", "doses", "dosing", "mg", "kg", "iv", "sc", "low", "high", "and", "or",
    "with", "plus", "of", "the", "for", "in", "arm", "group", "drug", "drugs", "treatment",
    "therapy", "phosphate", "buffered", "phosphate-buffered", "solution", "human",
    "inhibitor", "acetate", "hydrochloride", "sodium", "besylate", "malate", "mesylate",
    "recombinant", "monoclonal", "antibody", "cells", "cell", "combination", "regimen",
    "infusion", "vaccine", "polysaccharide", "conjugate", "ultra", "small", "extended",
    "release", "modified", "topical", "cream", "ointment", "nasal", "spray", "patch",
    "weekly", "daily", "twice", "once", "fixed", "liquid", "powder", "suspension",
    "intravenous", "subcutaneous", "intramuscular", "formulation", "new", "active",
    "comparator", "experimental", "investigational", "product", "study", "single",
    "multiple", "ascending", "loading", "maintenance", "infusions", "hcl", "free", "base",
    "film", "coated", "delayed", "sustained", "immediate", "chewable", "dispersible",
    "inhalation", "inhaled", "ophthalmic", "eye", "drops", "gel", "lotion", "foam",
    "transdermal", "sublingual", "buccal", "intranasal", "rectal", "vaginal", "pill",
    "pills", "syrup", "chemotherapy", "radiotherapy", "radiation", "surgery", "chemo",
    "followed", "then", "alone", "only", "either", "via", "per", "day", "days", "week",
    "weeks", "cycle", "cycles", "every", "dose-escalation", "escalation", "level", "levels",
    "tumor", "tumour", "agent", "agents", "administration", "administered", "part", "cohort",
    "personalized", "personalised", "autologous", "allogeneic", "derived", "based", "using",
    "containing", "reference", "conventional", "monotherapy", "high-dose", "low-dose",
    # Regimen words that some registrations use as the intervention's whole name.
    "variable", "adjusted", "titration", "titrated", "individualized", "individualised",
    "weight-based", "intermittent", "continuous", "short", "long", "course", "protocol",
    "strategy", "regimens", "schedule", "schedules", "bolus", "arms", "groups",
}
DOSE = re.compile(r"^\d+(?:\.\d+)?(?:mg|mcg|ug|g|ml|iu|units?|mg/kg|mg/m2|%)?$")
CONDITION_STOPWORDS = {"and", "or", "of", "the", "with", "in", "disease", "disorder",
                       "syndrome", "patients", "adult", "adults", "type", "chronic", "acute"}
HEALTHY = re.compile(r"\bhealthy\b|\bvolunteers?\b", re.I)
# MeSH C-tree branches used as therapeutic-area features (matched on ancestor terms).
THERAPEUTIC_AREAS = {
    "oncology": {"Neoplasms"},
    "infection": {"Infections", "Bacterial Infections and Mycoses", "Virus Diseases",
                  "Parasitic Diseases"},
    "cardiovascular": {"Cardiovascular Diseases"},
    "nervous_system": {"Nervous System Diseases"},
    "mental": {"Mental Disorders", "Behavior and Behavior Mechanisms"},
    "metabolic": {"Nutritional and Metabolic Diseases", "Endocrine System Diseases"},
    "immune": {"Immune System Diseases", "Autoimmune Diseases"},
    "respiratory": {"Respiratory Tract Diseases"},
    "digestive": {"Digestive System Diseases"},
    "musculoskeletal": {"Musculoskeletal Diseases", "Connective Tissue Diseases"},
    "skin": {"Skin and Connective Tissue Diseases"},
    "hematologic": {"Hemic and Lymphatic Diseases"},
    "urogenital": {"Urogenital Diseases", "Female Urogenital Diseases and Pregnancy Complications",
                   "Male Urogenital Diseases"},
    "eye": {"Eye Diseases"},
}
INDEX_FIELDS = ",".join((
    "NCTId", "Phase", "StudyType", "OverallStatus", "WhyStopped", "StudyFirstSubmitDate",
    "StudyFirstPostDate", "StartDate", "PrimaryCompletionDate", "PrimaryCompletionDateType",
    "CompletionDate", "CompletionDateType", "LeadSponsorName", "LeadSponsorClass",
    "InterventionType", "InterventionName", "InterventionOtherName", "InterventionMeshId",
    "Condition", "ConditionMeshId", "ConditionAncestorId", "ConditionAncestorTerm",
))


# ------------------------------------------------------------------ text normalisation

def name_tokens(name: str) -> set[str]:
    out = set()
    for token in re.findall(r"[a-z0-9][a-z0-9\-]+", (name or "").lower()):
        token = token.strip("-")
        if len(token) >= 4 and token not in NON_PRODUCT and not DOSE.match(token.replace("-", "")):
            out.add(token)
    return out


def split_components(name: str) -> list[str]:
    """ "X and Y", "X + Y", "X/Y" are separate components; comparators are dropped."""
    parts = [p.strip() for p in re.split(r"\s+(?:and|plus|with)\s+|[+/,;&]", (name or "").lower())
             if p.strip()]
    return [p for p in parts if not (set(re.findall(r"[a-z]+", p)) <= NON_PRODUCT)]


def condition_tokens(conditions: list[str]) -> set[str]:
    return {t for c in conditions for t in re.findall(r"[a-z0-9]+", c.lower())
            if len(t) >= 3 and t not in CONDITION_STOPWORDS}


def healthy_only(conditions: list[str]) -> bool:
    return bool(conditions) and all(HEALTHY.search(c) for c in conditions)


def date(value: str | None) -> str | None:
    """YYYY-MM-DD or YYYY-MM (taken as the 1st) → YYYY-MM-DD, else None."""
    if not value:
        return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return value
    if re.fullmatch(r"\d{4}-\d{2}", value):
        return value + "-01"
    return None


# ------------------------------------------------------------------ compact records

def compact(study: dict) -> dict:
    """The few fields the index keeps, from a v2 study (full or INDEX_FIELDS-only)."""
    p = study.get("protocolSection") or {}
    status = p.get("statusModule") or {}
    design = p.get("designModule") or {}
    sponsor = (p.get("sponsorCollaboratorsModule") or {}).get("leadSponsor") or {}
    derived = study.get("derivedSection") or {}
    cond = derived.get("conditionBrowseModule") or {}
    interventions = (p.get("armsInterventionsModule") or {}).get("interventions") or []
    return {
        "nct": (p.get("identificationModule") or {}).get("nctId"),
        "phases": design.get("phases") or [],
        "type": design.get("studyType"),
        "status": status.get("overallStatus"),
        "why_stopped": status.get("whyStopped"),
        "submitted": date(status.get("studyFirstSubmitDate")),
        "posted": date((status.get("studyFirstPostDateStruct") or {}).get("date")),
        "start": date((status.get("startDateStruct") or {}).get("date")),
        "primary_completion": date((status.get("primaryCompletionDateStruct") or {}).get("date")),
        "primary_completion_type": (status.get("primaryCompletionDateStruct") or {}).get("type"),
        "completion": date((status.get("completionDateStruct") or {}).get("date")),
        "completion_type": (status.get("completionDateStruct") or {}).get("type"),
        "sponsor": sponsor.get("name"),
        "sponsor_class": sponsor.get("class"),
        "products": [{"name": i.get("name") or "", "other_names": i.get("otherNames") or []}
                     for i in interventions if i.get("type") in {"DRUG", "BIOLOGICAL"}],
        "intervention_mesh": [m["id"] for m in
                              (derived.get("interventionBrowseModule") or {}).get("meshes") or []],
        "conditions": (p.get("conditionsModule") or {}).get("conditions") or [],
        "condition_mesh": [m["id"] for m in cond.get("meshes") or []],
        "condition_ancestors": [m["id"] for m in cond.get("ancestors") or []],
        "condition_ancestor_terms": [m["term"] for m in cond.get("ancestors") or []],
    }


def landmark(rec: dict) -> tuple[str | None, str | None]:
    """Actual primary completion, else actual overall completion: (date, which)."""
    if rec.get("primary_completion") and rec.get("primary_completion_type") == "ACTUAL":
        return rec["primary_completion"], "primary_completion"
    if rec.get("completion") and rec.get("completion_type") == "ACTUAL":
        return rec["completion"], "completion"
    return None, None


def therapeutic_areas(rec: dict) -> list[str]:
    terms = set(rec.get("condition_ancestor_terms") or [])
    return sorted(area for area, names in THERAPEUTIC_AREAS.items() if terms & names)


# ------------------------------------------------------------------ the index

class _UnionFind:
    def __init__(self):
        self.parent: dict[str, str] = {}

    def find(self, x: str) -> str:
        self.parent.setdefault(x, x)
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[x] != root:
            self.parent[x], x = root, self.parent[x]
        return root

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)


class _History:
    """Point-in-time programme history, one implementation for both index forms.

    Subclasses supply the alias map (``_alias``), ``_product_rows`` and
    ``_sponsor_history``; training reads them from the full RegistryIndex and
    serving from the much smaller ServingIndex, so both compute the same context.
    """
    _alias: dict[str, str]
    built_at: str

    def key(self, token: str) -> str:
        return self._alias.get(token, token)

    def component_keys(self, rec: dict) -> list[set[str]]:
        """Alias keys per product component; an empty set means unresolvable."""
        out = []
        products = rec.get("products") or []
        for product in products:
            parts = split_components(product["name"])
            for part in parts:
                names = [part] + (product["other_names"] if len(parts) == 1 else [])
                keys = {self.key(t) for n in names for t in name_tokens(n)}
                mesh = rec.get("intervention_mesh") or []
                if len(products) == 1 and len(parts) == 1 and len(mesh) == 1:
                    keys.add(self.key(f"mesh:{mesh[0]}"))
                out.append(keys)
        return out

    def product_keys(self, rec: dict) -> set[str]:
        return set().union(*self.component_keys(rec)) if rec.get("products") else set()

    def _product_rows(self, keys: set[str], day: str):
        raise NotImplementedError

    def _sponsor_history(self, sponsor: str) -> tuple[list[str], list[int]]:
        raise NotImplementedError

    def context(self, rec: dict, as_of: str) -> dict:
        """Programme and sponsor history strictly before ``as_of`` (YYYY-MM-DD...)."""
        day = as_of[:10]
        keys = self.product_keys(rec)
        rows = list(self._product_rows(keys, day))
        prior = [r for r in rows if r[2] != rec.get("nct")]
        ranks = [rank for _, rank, _, _ in prior]
        first = min((submitted for submitted, _, _, _ in prior), default=None)
        dates, sponsor_ranks = self._sponsor_history((rec.get("sponsor") or "").casefold())
        cut = bisect_left(dates, day)
        own_rank = max((PHASE_RANK.get(p, 0) for p in rec.get("phases") or []), default=0)
        recent = (datetime.fromisoformat(day) - timedelta(days=730)).date().isoformat()
        years = 0.0
        if first:
            years = (datetime.fromisoformat(day) - datetime.fromisoformat(first)).days / 365.25
        return {
            "as_of": day, "context_version": CONTEXT_VERSION, "index_version": INDEX_VERSION,
            "index_built_at": self.built_at,
            "product_resolved": bool(keys),
            "product_prior_trials": len(prior),
            "product_prior_max_phase": max(ranks, default=0),
            "product_prior_beyond_own_phase": sum(r > own_rank for r in ranks),
            "product_years_since_first_trial": round(max(0.0, years), 3),
            "product_prior_same_phase": sum(r == own_rank for r in ranks),
            "product_prior_trials_2y": sum(1 for submitted, _, _, _ in prior if submitted >= recent),
            # Many sponsors already using a product marks an established generic. The
            # count includes the trial itself and stops at 51, as sponsor_count does.
            "product_prior_sponsors": min(len({sponsor for _, _, _, sponsor in rows}), 51)
            if keys else 0,
            "sponsor_prior_trials": cut,
            "sponsor_prior_trials_2y": cut - bisect_left(dates, recent),
            "sponsor_prior_late_phase_trials": sum(1 for r in sponsor_ranks[:cut] if r >= 3),
            "therapeutic_areas": therapeutic_areas(rec),
        }


class RegistryIndex(_History):
    MAX_ALIAS_GROUP = 60  # larger groups are noise from free-text alias fields
    ALIAS_SHARE = 0.2

    def __init__(self, records: list[dict], built_at: str):
        self.built_at = built_at
        self.records = {r["nct"]: r for r in records if r.get("nct")}
        self._build_aliases()
        self.by_product: dict[str, list[tuple[str, int, str]]] = defaultdict(list)
        self.by_sponsor: dict[str, list[tuple[str, int]]] = defaultdict(list)
        for rec in self.records.values():
            rank = max((PHASE_RANK.get(p, 0) for p in rec["phases"]), default=0)
            if rec.get("submitted"):
                for key in self.product_keys(rec):
                    self.by_product[key].append((rec["submitted"], rank, rec["nct"]))
                if rec.get("sponsor"):
                    self.by_sponsor[rec["sponsor"].casefold()].append((rec["submitted"], rank))
        for table in (self.by_product, self.by_sponsor):
            for rows in table.values():
                rows.sort()
        self._sponsor_columns = {name: ([d for d, _ in rows], [r for _, r in rows])
                                 for name, rows in self.by_sponsor.items()}
        self.product_df = {k: len({n for _, _, n in v}) for k, v in self.by_product.items()}

    # --- aliases
    def _build_aliases(self) -> None:
        """Join names that are consistently listed as the same single product.

        Two names join when they appear together in at least two single-product
        intervention entries *and* in at least ``ALIAS_SHARE`` of the entries of
        the rarer name. One noisy entry can't chain two popular drugs together,
        while a code name listed with its generic name most of the time joins it.
        Names that trials list as separate interventions never join.
        """
        edges, freq, apart = Counter(), Counter(), Counter()
        for rec in self.records.values():
            products = rec.get("products") or []
            # Names listed as separate interventions of one trial are co-administered
            # drugs, not aliases (venetoclax with azacitidine, capecitabine with irinotecan).
            if 1 < len(products) <= 8:
                entries = [set(name_tokens(p["name"])) for p in products]
                seen = set()
                for i, j in combinations(range(len(entries)), 2):
                    for a in entries[i]:
                        for b in entries[j]:
                            if a != b:
                                seen.add((a, b) if a < b else (b, a))
                apart.update(seen)
            for product in products:
                if len(split_components(product["name"])) != 1:
                    continue
                groups = [name_tokens(n) for n in [product["name"], *product["other_names"]]]
                # One-word names only: "trastuzumab deruxtecan" must not bridge
                # trastuzumab to every other deruxtecan conjugate.
                groups = [g for g in groups if len(g) == 1]
                if not groups:
                    continue
                tokens = sorted(set().union(*groups))
                mesh = rec.get("intervention_mesh") or []
                if len(products) == 1 and len(mesh) == 1:
                    tokens.append(f"mesh:{mesh[0]}")
                freq.update(tokens)
                for a, b in combinations(sorted(tokens), 2):
                    edges[(a, b)] += 1
        partners = Counter()
        for a, b in edges:
            partners[a] += 1
            partners[b] += 1
        # Class words and company prefixes ("parp", "isis") sit beside many different
        # products; they may join a group but never bridge two.
        bridges = {t for t, n in partners.items()
                   if n >= 10 and n >= 0.25 * freq[t] and not t.startswith("mesh:")}

        def share(a, b):
            return edges[(a, b)] / min(freq[a], freq[b])

        candidates = [(a, b) for (a, b), count in edges.items()
                      if count >= 2 and share(a, b) >= self.ALIAS_SHARE
                      and a not in bridges and b not in bridges
                      and not (apart[(a, b)] >= 2 and apart[(a, b)] >= 0.1 * count)]
        uf = _UnionFind()
        for a, b in candidates:
            uf.union(a, b)
        sizes = Counter(uf.find(x) for x in list(uf.parent))
        oversized = {root for root, n in sizes.items() if n > self.MAX_ALIAS_GROUP}
        if oversized:
            # Re-split oversized groups on a stricter share instead of dropping them.
            strict = _UnionFind()
            for a, b in candidates:
                if uf.find(a) in oversized and share(a, b) >= 0.5:
                    strict.union(a, b)
            for x in [x for x in list(uf.parent) if uf.find(x) in oversized]:
                uf.parent[x] = x
            for x in list(strict.parent):
                uf.parent[x] = strict.find(x)
            sizes = Counter(uf.find(x) for x in list(uf.parent))
        self._alias = {x: uf.find(x) for x in uf.parent if sizes[uf.find(x)] <= self.MAX_ALIAS_GROUP}

    # --- indications
    def same_indication(self, a: dict, b: dict) -> dict:
        """Same condition MeSH, one condition nested under the other, or word overlap.

        Sharing a broad ancestor ("Carcinoma", "Urogenital Neoplasms") is not
        enough; one trial's own condition must sit under the other's.
        """
        mesh_a, mesh_b = set(a.get("condition_mesh") or []), set(b.get("condition_mesh") or [])
        mesh = mesh_a & mesh_b
        nested = ((mesh_a & set(b.get("condition_ancestors") or []))
                  | (mesh_b & set(a.get("condition_ancestors") or [])))
        ta, tb = condition_tokens(a.get("conditions") or []), condition_tokens(b.get("conditions") or [])
        jaccard = len(ta & tb) / len(ta | tb) if ta | tb else 0.0
        return {"same_indication": bool(mesh or nested or jaccard >= 0.34),
                "shared_condition_mesh": sorted(mesh), "nested_condition_mesh": sorted(nested),
                "condition_jaccard": round(jaccard, 3)}

    def sponsor_count(self, keys: set[str], before: str, stop_after: int = 1_000_000) -> int:
        """Distinct lead sponsors of trials of these products registered before a date."""
        seen = set()
        for r in self.trials_of(keys, before=before):
            seen.add((r.get("sponsor") or "").casefold())
            if len(seen) > stop_after:
                break
        return len(seen)

    # --- lookups
    def trials_of(self, keys: set[str], after: str | None = None, before: str | None = None):
        seen = set()
        for k in keys:
            for submitted, _rank, nct in self.by_product.get(k, []):
                if (after is None or submitted > after) and (before is None or submitted < before):
                    if nct not in seen:
                        seen.add(nct)
                        yield self.records[nct]

    # --- history lookups that the shared context() reads
    def _product_rows(self, keys: set[str], day: str):
        """(submitted, rank, nct, sponsor) of trials of these products registered before day."""
        seen = set()
        for k in keys:
            for submitted, rank, nct in self.by_product.get(k, []):
                if submitted >= day:
                    break
                if nct not in seen:
                    seen.add(nct)
                    yield submitted, rank, nct, (self.records[nct].get("sponsor") or "").casefold()

    def _sponsor_history(self, sponsor: str) -> tuple[list[str], list[int]]:
        return self._sponsor_columns.get(sponsor, ([], []))

    def serving_data(self) -> dict:
        """The slice context() reads, for ServingIndex: no conditions, names or statuses."""
        sponsors = sorted({(r.get("sponsor") or "").casefold() for r in self.records.values()})
        number = {name: i for i, name in enumerate(sponsors)}
        products = {}
        for key, rows in self.by_product.items():
            products[key] = [[d for d, _, _ in rows], [r for _, r, _ in rows],
                             [int(n[3:]) for _, _, n in rows],
                             [number[(self.records[n].get("sponsor") or "").casefold()] for _, _, n in rows]]
        return {"built_at": self.built_at, "alias": self._alias, "sponsors": sponsors,
                "products": products,
                "sponsor_history": {name: [dates, ranks] for name, (dates, ranks)
                                    in self._sponsor_columns.items()}}

    # --- io
    @classmethod
    def load(cls, path: str | Path) -> RegistryIndex:
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            header = json.loads(fh.readline())
            if header.get("index_version") != INDEX_VERSION:
                raise ValueError("Unsupported registry index version.")
            records = [json.loads(line) for line in fh if line.strip()]
        return cls(records, header["built_at"])

    @staticmethod
    def write(path: str | Path, records: list[dict], built_at: str | None = None) -> None:
        built_at = built_at or datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        with gzip.open(path, "wt", encoding="utf-8") as fh:
            fh.write(json.dumps({"index_version": INDEX_VERSION, "built_at": built_at,
                                 "records": len(records)}) + "\n")
            for rec in records:
                fh.write(json.dumps(rec, separators=(",", ":")) + "\n")


class ServingIndex(_History):
    """The part of a RegistryIndex that context() reads, small enough for a web worker.

    The full index keeps every trial's conditions, names and statuses for labelling
    and takes over a gigabyte to load. Serving only needs the alias map and, per
    product and per sponsor, each earlier trial's registration date and phase, so
    this holds those as columns. A trial's own record comes from its live snapshot.
    """
    records: dict = {}

    def __init__(self, data: dict):
        self.built_at = data["built_at"]
        self._alias = data["alias"]
        sponsors = data["sponsors"]
        # Registration dates repeat across trials; one string per date keeps memory low.
        dates: dict[str, str] = {}
        self._products = {
            key: ([dates.setdefault(d, d) for d in days], ranks, ncts, [sponsors[i] for i in who])
            for key, (days, ranks, ncts, who) in data["products"].items()}
        self._sponsors = {name: ([dates.setdefault(d, d) for d in days], ranks)
                          for name, (days, ranks) in data["sponsor_history"].items()}

    def _product_rows(self, keys: set[str], day: str):
        seen = set()
        for k in keys:
            days, ranks, ncts, sponsors = self._products.get(k, ([], [], [], []))
            for i in range(bisect_left(days, day)):
                if ncts[i] not in seen:
                    seen.add(ncts[i])
                    yield days[i], ranks[i], f"NCT{ncts[i]:08d}", sponsors[i]

    def _sponsor_history(self, sponsor: str) -> tuple[list[str], list[int]]:
        return self._sponsors.get(sponsor, ([], []))

    @staticmethod
    def write(path: str | Path, index: RegistryIndex) -> None:
        with gzip.open(path, "wt", encoding="utf-8") as fh:
            fh.write(json.dumps({"index_version": INDEX_VERSION, "serving_version": SERVING_VERSION,
                                 "built_at": index.built_at, "records": len(index.records)}) + "\n")
            fh.write(json.dumps(index.serving_data(), separators=(",", ":")) + "\n")


@lru_cache(maxsize=2)
def load_index(path: str) -> RegistryIndex | ServingIndex:
    """One index per path per process: the full index, or the serving slice of one."""
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        header = json.loads(fh.readline())
        if "serving_version" in header:
            if header.get("index_version") != INDEX_VERSION or header["serving_version"] != SERVING_VERSION:
                raise ValueError("Unsupported serving index version.")
            return ServingIndex(json.loads(fh.readline()))
    return RegistryIndex.load(path)


def attach_context(row: dict, index: RegistryIndex | ServingIndex, as_of: str) -> dict:
    """Add programme history strictly before ``as_of`` to a snapshot row."""
    rec = index.records.get(row["nct_id"]) or compact(row["study"])
    row["context"] = index.context(rec, as_of)
    return row


def context_features(context: dict | None) -> dict[str, float]:
    """Numeric model features from a snapshot's context block (shared train/serve)."""
    if not context:
        return {}
    out = {
        "ctx_product_resolved": float(bool(context["product_resolved"])),
        "ctx_product_prior_trials_log": math.log1p(context["product_prior_trials"]),
        "ctx_product_prior_max_phase": float(context["product_prior_max_phase"]),
        "ctx_product_prior_beyond_own_phase_log": math.log1p(context["product_prior_beyond_own_phase"]),
        "ctx_product_years_since_first_trial_log": math.log1p(context["product_years_since_first_trial"]),
        "ctx_sponsor_prior_trials_log": math.log1p(context["sponsor_prior_trials"]),
        "ctx_sponsor_prior_late_phase_log": math.log1p(context["sponsor_prior_late_phase_trials"]),
        "ctx_product_prior_same_phase_log": math.log1p(context.get("product_prior_same_phase", 0)),
        "ctx_product_prior_trials_2y_log": math.log1p(context.get("product_prior_trials_2y", 0)),
        "ctx_product_prior_sponsors_log": math.log1p(context.get("product_prior_sponsors", 0)),
        "ctx_product_marketed": float(context["product_prior_max_phase"] >= 4),
        "ctx_sponsor_prior_trials_2y_log": math.log1p(context.get("sponsor_prior_trials_2y", 0)),
    }
    out.update({f"ctx_area_{area}": 1.0 for area in context.get("therapeutic_areas") or []})
    return out
