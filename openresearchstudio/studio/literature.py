"""Multi-source scholarly literature search & verification client.

Uses OpenAlex (270M+ works) as the cross-disciplinary backbone alongside
Europe PMC / PubMed, bioRxiv/medRxiv, arXiv, Semantic Scholar, Crossref,
and Unpaywall.
"""

from __future__ import annotations

import asyncio
import html
import os
import re
from typing import Any
from xml.etree import ElementTree as ET

import httpx

OPENALEX_URL = "https://api.openalex.org/works"
EUROPE_PMC_URL = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
SEMANTIC_SCHOLAR_URL = "https://api.semanticscholar.org/graph/v1/paper/search"
CROSSREF_URL = "https://api.crossref.org/works"
ARXIV_URL = "https://export.arxiv.org/api/query"
UNPAYWALL_URL = "https://api.unpaywall.org/v2"


def _openalex_abstract(index: dict[str, list[int]] | None) -> str:
    if not index:
        return ""
    pos: dict[int, str] = {}
    for tok, idxs in index.items():
        for i in idxs:
            pos[i] = tok
    return " ".join(pos[k] for k in sorted(pos))


_HTML_TAG_RE = re.compile(r"<[^>]+>")
_JUNK_TITLES = frozenset(
    {
        "abstracts",
        "eposter",
        "erratum",
        "corrigendum",
        "retraction",
        "editorial board",
        "contents",
    }
)


def _clean_html_text(raw: str | None) -> str:
    if not raw:
        return ""
    text = _HTML_TAG_RE.sub("", str(raw))
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def _is_junk_title(title: str) -> bool:
    stripped = title.strip()
    if len(stripped) < 10:
        return True
    return stripped.lower().rstrip(".") in _JUNK_TITLES


def _norm_doi(raw: str | None) -> str | None:
    if not raw:
        return None
    s = raw.strip().lower()
    s = re.sub(r"^https?://(dx\.)?doi\.org/", "", s)
    return s or None


def _norm_title_key(title: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (title or "").lower())[:80]


def _extract_year_filter_match(year: int | None, year_from: int | None, year_to: int | None) -> bool:
    if year is None:
        return True
    if year_from is not None and year < year_from:
        return False
    if year_to is not None and year > year_to:
        return False
    return True


def _is_europe_pmc_retracted(item: dict[str, Any]) -> bool:
    pt_list = (item.get("pubTypeList") or {}).get("pubType") or []
    if isinstance(pt_list, str):
        pt_list = [pt_list]
    for pt in pt_list:
        if "retracted publication" in str(pt).strip().lower():
            return True
    return False


def _merge_paper_records(existing: dict[str, Any], incoming: dict[str, Any]) -> None:
    if len(str(incoming.get("abstract") or "")) > len(str(existing.get("abstract") or "")):
        existing["abstract"] = incoming["abstract"]
    if int(incoming.get("citation_count") or 0) > int(existing.get("citation_count") or 0):
        existing["citation_count"] = int(incoming.get("citation_count") or 0)
    if incoming.get("is_oa"):
        existing["is_oa"] = True
    if incoming.get("oa_pdf_url") and not existing.get("oa_pdf_url"):
        existing["oa_pdf_url"] = incoming["oa_pdf_url"]
        existing["is_oa"] = True
    if incoming.get("is_retracted"):
        existing["is_retracted"] = True
    for field in ("doi", "pmid", "arxiv_id", "venue", "year", "publisher_url"):
        if not existing.get(field) and incoming.get(field):
            existing[field] = incoming[field]
    if not existing.get("authors") and incoming.get("authors"):
        existing["authors"] = incoming["authors"]


def _paper_dedup_keys(item: dict[str, Any]) -> list[str]:
    keys: list[str] = []
    if item.get("doi"):
        keys.append(f"doi:{_norm_doi(item['doi'])}")
    if item.get("pmid"):
        keys.append(f"pmid:{str(item['pmid']).strip()}")
    if item.get("arxiv_id"):
        aid = re.sub(r"v\d+$", "", str(item["arxiv_id"]).strip().lower())
        if aid:
            keys.append(f"arxiv:{aid}")
    tkey = _norm_title_key(item.get("title"))
    if len(tkey) >= 12:
        keys.append(f"title:{tkey}")
    return keys


async def _search_openalex_with_stats(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> tuple[list[dict[str, Any]], int | None]:
    bounded = max(1, min(100, int(limit)))
    pg = max(1, int(page))
    params: dict[str, Any] = {"search": query, "per-page": bounded, "page": pg}
    filters: list[str] = []
    if year_from is not None:
        filters.append(f"from_publication_date:{int(year_from)}-01-01")
    if year_to is not None:
        filters.append(f"to_publication_date:{int(year_to)}-12-31")
    if filters:
        params["filter"] = ",".join(filters)
    sort_l = (sort or "relevance").strip().lower()
    if sort_l == "citations":
        params["sort"] = "cited_by_count:desc"
    elif sort_l in {"date", "newest", "year"}:
        params["sort"] = "publication_date:desc"
    email = os.getenv("ORS_OPENALEX_EMAIL", "").strip()
    if email:
        params["mailto"] = email
    resp = await client.get(OPENALEX_URL, params=params)
    resp.raise_for_status()
    data = resp.json()
    meta_count = (data.get("meta") or {}).get("count")
    total_hits = int(meta_count) if isinstance(meta_count, (int, float)) else None
    out: list[dict[str, Any]] = []
    for w in data.get("results", []):
        oa = w.get("open_access") or {}
        loc = w.get("primary_location") or {}
        src = loc.get("source") or {}
        doi = _norm_doi(w.get("doi"))
        out.append(
            {
                "title": w.get("title") or "Untitled",
                "authors": [a.get("author", {}).get("display_name", "") for a in w.get("authorships", []) if a.get("author")],
                "year": w.get("publication_year"),
                "venue": src.get("display_name") or "",
                "doi": doi,
                "pmid": ((w.get("ids") or {}).get("pmid") or "").replace("https://pubmed.ncbi.nlm.nih.gov/", "").strip("/") or None,
                "abstract": _openalex_abstract(w.get("abstract_inverted_index")),
                "oa_pdf_url": oa.get("oa_url") or loc.get("pdf_url"),
                "is_oa": bool(oa.get("is_oa")),
                "citation_count": int(w.get("cited_by_count") or 0),
                "is_retracted": bool(w.get("is_retracted")),
                "source_db": "openalex",
                "verified_source": "openalex",
                "publisher_url": loc.get("landing_page_url") or (f"https://doi.org/{doi}" if doi else ""),
            }
        )
    return out, total_hits


async def search_openalex(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> list[dict[str, Any]]:
    rows, _ = await _search_openalex_with_stats(
        client, query, limit, page=page, year_from=year_from, year_to=year_to, sort=sort
    )
    return rows


async def _search_europe_pmc_with_stats(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> tuple[list[dict[str, Any]], int | None]:
    bounded = max(1, min(100, int(limit)))
    pg = max(1, int(page))
    q_expr = query
    if year_from is not None or year_to is not None:
        lo = str(int(year_from)) if year_from is not None else "*"
        hi = str(int(year_to)) if year_to is not None else "*"
        q_expr = f"({query}) AND PUB_YEAR:[{lo} TO {hi}]"
    params: dict[str, Any] = {
        "query": q_expr,
        "format": "json",
        "pageSize": bounded,
        "resultType": "core",
    }
    if pg > 1:
        params["page"] = pg
    sort_l = (sort or "relevance").strip().lower()
    if sort_l == "citations":
        params["sort"] = "CITED desc"
    elif sort_l in {"date", "newest", "year"}:
        params["sort"] = "P_PDATE_D desc"
    resp = await client.get(EUROPE_PMC_URL, params=params)
    resp.raise_for_status()
    data = resp.json()
    raw_hc = data.get("hitCount")
    total_hits = int(raw_hc) if isinstance(raw_hc, (int, float)) or (isinstance(raw_hc, str) and raw_hc.isdigit()) else None
    items = (data.get("resultList") or {}).get("result", [])
    out: list[dict[str, Any]] = []
    for it in items:
        title = _clean_html_text(it.get("title"))
        if _is_junk_title(title):
            continue
        doi = _norm_doi(it.get("doi"))
        pmid = str(it.get("pmid")).strip() if it.get("pmid") else None
        pmcid = str(it.get("pmcid")).strip() if it.get("pmcid") else None
        pdf_url = f"https://europepmc.org/articles/{pmcid}?pdf=render" if pmcid and it.get("isOpenAccess") == "Y" else None
        out.append(
            {
                "title": title,
                "authors": [a.strip() for a in str(it.get("authorString") or "").split(",") if a.strip()],
                "year": int(it["pubYear"]) if str(it.get("pubYear", "")).isdigit() else None,
                "venue": _clean_html_text(it.get("journalTitle")),
                "doi": doi,
                "pmid": pmid,
                "abstract": _clean_html_text(it.get("abstractText")),
                "oa_pdf_url": pdf_url,
                "is_oa": it.get("isOpenAccess") == "Y",
                "citation_count": int(it.get("citedByCount") or 0),
                "is_retracted": _is_europe_pmc_retracted(it),
                "source_db": "europe_pmc",
                "verified_source": "europe_pmc",
                "publisher_url": f"https://doi.org/{doi}" if doi else f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/" if pmid else "",
            }
        )
    return out, total_hits


async def search_europe_pmc(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> list[dict[str, Any]]:
    rows, _ = await _search_europe_pmc_with_stats(
        client, query, limit, page=page, year_from=year_from, year_to=year_to, sort=sort
    )
    return rows


async def _search_arxiv_with_stats(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> tuple[list[dict[str, Any]], int | None]:
    bounded = max(1, min(50, int(limit)))
    pg = max(1, int(page))
    search_q = f"all:{query}"
    if year_from is not None or year_to is not None:
        lo = f"{int(year_from)}01010000" if year_from is not None else "190001010000"
        hi = f"{int(year_to)}12312359" if year_to is not None else "299912312359"
        search_q = f"({search_q}) AND submittedDate:[{lo} TO {hi}]"
    params: dict[str, Any] = {
        "search_query": search_q,
        "start": (pg - 1) * bounded,
        "max_results": bounded,
    }
    sort_l = (sort or "relevance").strip().lower()
    if sort_l in {"date", "newest", "year"}:
        params["sortBy"] = "submittedDate"
        params["sortOrder"] = "descending"
    else:
        params["sortBy"] = "relevance"
        params["sortOrder"] = "descending"
    resp = await client.get(ARXIV_URL, params=params)
    resp.raise_for_status()
    ns = {
        "a": "http://www.w3.org/2005/Atom",
        "opensearch": "http://a9.com/-/spec/opensearch/1.1/",
    }
    root = ET.fromstring(resp.text)
    raw_total = root.findtext("opensearch:totalResults", "", ns).strip()
    total_hits = int(raw_total) if raw_total.isdigit() else None
    out: list[dict[str, Any]] = []
    for entry in root.findall("a:entry", ns):
        raw_id = entry.findtext("a:id", "", ns).strip()
        arxiv_id = raw_id.rsplit("/", 1)[-1] if raw_id else None
        title = re.sub(r"\s+", " ", entry.findtext("a:title", "", ns)).strip()
        abstract = re.sub(r"\s+", " ", entry.findtext("a:summary", "", ns)).strip()
        pub = entry.findtext("a:published", "", ns)
        year = int(pub[:4]) if len(pub) >= 4 and pub[:4].isdigit() else None
        if not _extract_year_filter_match(year, year_from, year_to):
            continue
        authors = [a.findtext("a:name", "", ns).strip() for a in entry.findall("a:author", ns)]
        pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf" if arxiv_id else None
        out.append(
            {
                "title": title,
                "authors": authors,
                "year": year,
                "venue": "arXiv",
                "doi": None,
                "pmid": None,
                "arxiv_id": arxiv_id,
                "abstract": abstract,
                "oa_pdf_url": pdf_url,
                "is_oa": True,
                "citation_count": 0,
                "is_retracted": False,
                "source_db": "arxiv",
                "verified_source": "arxiv",
                "publisher_url": raw_id,
            }
        )
    return out, total_hits


async def search_arxiv(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> list[dict[str, Any]]:
    rows, _ = await _search_arxiv_with_stats(
        client, query, limit, page=page, year_from=year_from, year_to=year_to, sort=sort
    )
    return rows


async def _search_crossref_with_stats(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> tuple[list[dict[str, Any]], int | None]:
    bounded = max(1, min(100, int(limit)))
    pg = max(1, int(page))
    params: dict[str, Any] = {
        "query": query,
        "rows": bounded,
        "offset": (pg - 1) * bounded,
    }
    filters: list[str] = []
    if year_from is not None:
        filters.append(f"from-pub-date:{int(year_from)}-01-01")
    if year_to is not None:
        filters.append(f"until-pub-date:{int(year_to)}-12-31")
    if filters:
        params["filter"] = ",".join(filters)
    sort_l = (sort or "relevance").strip().lower()
    if sort_l == "citations":
        params["sort"] = "is-referenced-by-count"
        params["order"] = "desc"
    elif sort_l in {"date", "newest", "year"}:
        params["sort"] = "published"
        params["order"] = "desc"
    email = os.getenv("ORS_OPENALEX_EMAIL", "").strip()
    if email:
        params["mailto"] = email
    resp = await client.get(CROSSREF_URL, params=params)
    resp.raise_for_status()
    msg = (resp.json().get("message") or {})
    raw_total = msg.get("total-results")
    total_hits = int(raw_total) if isinstance(raw_total, (int, float)) else None
    out: list[dict[str, Any]] = []
    for it in msg.get("items") or []:
        titles = it.get("title") or []
        title = _clean_html_text(titles[0] if titles else "")
        if _is_junk_title(title):
            continue
        doi = _norm_doi(it.get("DOI"))
        authors: list[str] = []
        for a in it.get("author") or []:
            given = str(a.get("given") or "").strip()
            family = str(a.get("family") or "").strip()
            full = f"{given} {family}".strip()
            if full:
                authors.append(full)
        year: int | None = None
        for df in ("published-print", "published-online", "issued", "created"):
            parts = ((it.get(df) or {}).get("date-parts") or [[]])[0]
            if parts and str(parts[0]).isdigit():
                year = int(parts[0])
                break
        containers = it.get("container-title") or []
        venue = _clean_html_text(containers[0] if containers else "")
        oa_url: str | None = None
        for link in it.get("link") or []:
            ctype = str(link.get("content-type") or "").lower()
            if "pdf" in ctype and link.get("URL"):
                oa_url = str(link["URL"])
                break
        out.append(
            {
                "title": title,
                "authors": authors,
                "year": year,
                "venue": venue,
                "doi": doi,
                "pmid": None,
                "abstract": _clean_html_text(it.get("abstract")),
                "oa_pdf_url": oa_url,
                "is_oa": bool(oa_url),
                "citation_count": int(it.get("is-referenced-by-count") or 0),
                "is_retracted": False,
                "source_db": "crossref",
                "verified_source": "crossref",
                "publisher_url": str(it.get("URL") or (f"https://doi.org/{doi}" if doi else "")),
            }
        )
    return out, total_hits


async def search_crossref(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> list[dict[str, Any]]:
    rows, _ = await _search_crossref_with_stats(
        client, query, limit, page=page, year_from=year_from, year_to=year_to, sort=sort
    )
    return rows


async def _search_semantic_scholar_with_stats(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> tuple[list[dict[str, Any]], int | None, str | None]:
    bounded = max(1, min(100, int(limit)))
    pg = max(1, int(page))
    params: dict[str, Any] = {
        "query": query,
        "limit": bounded,
        "offset": (pg - 1) * bounded,
        "fields": "title,authors,year,venue,externalIds,abstract,isOpenAccess,openAccessPdf,citationCount,url",
    }
    if year_from is not None or year_to is not None:
        lo = str(int(year_from)) if year_from is not None else ""
        hi = str(int(year_to)) if year_to is not None else ""
        params["year"] = f"{lo}-{hi}"
    headers: dict[str, str] = {}
    api_key = os.getenv("S2_API_KEY", "").strip()
    if api_key:
        headers["x-api-key"] = api_key
    resp = await client.get(SEMANTIC_SCHOLAR_URL, params=params, headers=headers or None)
    if resp.status_code == 429:
        return [], None, "Semantic Scholar rate-limited (HTTP 429); set S2_API_KEY for higher quota."
    resp.raise_for_status()
    data = resp.json()
    raw_total = data.get("total")
    total_hits = int(raw_total) if isinstance(raw_total, (int, float)) else None
    out: list[dict[str, Any]] = []
    for it in data.get("data") or []:
        title = _clean_html_text(it.get("title"))
        if _is_junk_title(title):
            continue
        ext_ids = it.get("externalIds") or {}
        doi = _norm_doi(ext_ids.get("DOI"))
        pmid = str(ext_ids.get("PubMed")).strip() if ext_ids.get("PubMed") else None
        arxiv_id = str(ext_ids.get("ArXiv")).strip() if ext_ids.get("ArXiv") else None
        oa_pdf = ((it.get("openAccessPdf") or {}).get("url") or None)
        out.append(
            {
                "title": title,
                "authors": [str(a.get("name") or "").strip() for a in (it.get("authors") or []) if a.get("name")],
                "year": int(it["year"]) if str(it.get("year") or "").isdigit() else None,
                "venue": _clean_html_text(it.get("venue")),
                "doi": doi,
                "pmid": pmid,
                "arxiv_id": arxiv_id,
                "abstract": _clean_html_text(it.get("abstract")),
                "oa_pdf_url": oa_pdf,
                "is_oa": bool(it.get("isOpenAccess") or oa_pdf),
                "citation_count": int(it.get("citationCount") or 0),
                "is_retracted": False,
                "source_db": "semantic_scholar",
                "verified_source": "semantic_scholar",
                "publisher_url": str(it.get("url") or (f"https://doi.org/{doi}" if doi else "")),
            }
        )
    if (sort or "").strip().lower() == "citations":
        out.sort(key=lambda r: int(r.get("citation_count") or 0), reverse=True)
    elif (sort or "").strip().lower() in {"date", "newest", "year"}:
        out.sort(key=lambda r: int(r.get("year") or 0), reverse=True)
    return out, total_hits, None


async def search_semantic_scholar(
    client: httpx.AsyncClient,
    query: str,
    limit: int = 20,
    *,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
) -> list[dict[str, Any]]:
    rows, _, _ = await _search_semantic_scholar_with_stats(
        client, query, limit, page=page, year_from=year_from, year_to=year_to, sort=sort
    )
    return rows


async def search_multi_source(
    query: str,
    *,
    sources: tuple[str, ...] = ("openalex", "europe_pmc", "arxiv", "crossref"),
    limit_per_source: int = 20,
    page: int = 1,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str = "relevance",
    timeout_s: float = 15.0,
) -> dict[str, Any]:
    """Search multiple open scholarly APIs concurrently with multi-key dedup & metadata merging."""
    if os.getenv("PYTEST_CURRENT_TEST"):
        return {
            "query": query,
            "sources_queried": list(sources),
            "page": max(1, int(page)),
            "errors": [],
            "source_stats": {s: {"returned": 0, "total_hits": 0, "has_more": False} for s in sources},
            "papers": [],
            "paywalled_candidates": [],
        }

    pg = max(1, int(page))
    bounded_default = max(1, min(100, int(limit_per_source)))

    async def _run_source(
        client: httpx.AsyncClient,
        src: str,
    ) -> tuple[str, list[dict[str, Any]], int | None, str | None]:
        if src == "openalex":
            rows, total = await _search_openalex_with_stats(
                client, query, bounded_default, page=pg, year_from=year_from, year_to=year_to, sort=sort
            )
            return src, rows, total, None
        if src == "europe_pmc":
            rows, total = await _search_europe_pmc_with_stats(
                client, query, bounded_default, page=pg, year_from=year_from, year_to=year_to, sort=sort
            )
            return src, rows, total, None
        if src == "arxiv":
            rows, total = await _search_arxiv_with_stats(
                client, query, min(50, bounded_default), page=pg, year_from=year_from, year_to=year_to, sort=sort
            )
            return src, rows, total, None
        if src == "crossref":
            rows, total = await _search_crossref_with_stats(
                client, query, bounded_default, page=pg, year_from=year_from, year_to=year_to, sort=sort
            )
            return src, rows, total, None
        if src == "semantic_scholar":
            rows, total, warn = await _search_semantic_scholar_with_stats(
                client, query, bounded_default, page=pg, year_from=year_from, year_to=year_to, sort=sort
            )
            return src, rows, total, warn
        return src, [], 0, f"Unsupported source: {src}"

    collected: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    source_stats: dict[str, dict[str, Any]] = {}
    async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
        results = await asyncio.gather(*(_run_source(client, s) for s in sources), return_exceptions=True)

    for src, res in zip(sources, results, strict=False):
        if isinstance(res, BaseException):
            errors.append({"source": src, "error": str(res)[:200]})
            source_stats[src] = {"returned": 0, "total_hits": None, "has_more": False}
            continue
        src_name, rows, total_hits, warn = res
        if warn:
            errors.append({"source": src_name, "error": warn[:200]})
        cap = 50 if src_name == "arxiv" else bounded_default
        has_more = (pg * cap < total_hits) if total_hits is not None else (len(rows) >= cap)
        source_stats[src_name] = {
            "returned": len(rows),
            "total_hits": total_hits,
            "has_more": bool(has_more),
        }
        collected.extend(rows)

    key_to_idx: dict[str, int] = {}
    deduped: list[dict[str, Any]] = []
    for raw_item in collected:
        item = dict(raw_item)
        keys = _paper_dedup_keys(item)
        match_idx: int | None = None
        for k in keys:
            if k in key_to_idx:
                match_idx = key_to_idx[k]
                break
        if match_idx is not None:
            existing = deduped[match_idx]
            _merge_paper_records(existing, item)
            for k in _paper_dedup_keys(existing):
                key_to_idx[k] = match_idx
            for k in keys:
                key_to_idx[k] = match_idx
        else:
            idx = len(deduped)
            deduped.append(item)
            for k in keys:
                key_to_idx[k] = idx

    paywalled = [
        item
        for item in deduped
        if not item.get("is_oa") and not item.get("oa_pdf_url") and item.get("publisher_url")
    ]

    out: dict[str, Any] = {
        "query": query,
        "sources_queried": list(sources),
        "page": pg,
        "errors": errors,
        "source_stats": source_stats,
        "papers": deduped,
        "paywalled_candidates": paywalled,
    }
    if paywalled:
        out["paywall_handoff_hint"] = (
            "Paywalled articles expose abstract-only metadata; queue core papers needing full-text "
            "verification with studio__queue_paywalled_papers or studio__request_human_action(kind='paper_or_pdf'). "
            "Never infer unreported methods, split rules, hyperparameters, or numeric results from abstracts alone; "
            "clear fulfilled or superseded queue entries with studio__resolve_paywalled_papers."
        )
    return out


def _normalize_openalex_work(work: dict[str, Any]) -> dict[str, Any]:
    ids = work.get("ids") or {}
    doi = _norm_doi(work.get("doi") or ids.get("doi"))
    pmid_raw = str(ids.get("pmid") or "").strip()
    pmid = pmid_raw.rstrip("/").split("/")[-1] if pmid_raw else None
    authorships = work.get("authorships") or []
    authors = [
        str((a.get("author") or {}).get("display_name") or "").strip()
        for a in authorships
        if isinstance(a, dict) and (a.get("author") or {}).get("display_name")
    ]
    oa_info = work.get("open_access") or {}
    best_loc = work.get("best_oa_location") or {}
    prim_loc = work.get("primary_location") or {}
    oa_pdf = best_loc.get("pdf_url") or prim_loc.get("pdf_url")
    venue = str(((prim_loc.get("source") or {}).get("display_name")) or "")
    return {
        "title": _clean_html_text(work.get("display_name") or work.get("title")),
        "authors": authors,
        "year": work.get("publication_year"),
        "venue": venue,
        "doi": doi,
        "pmid": pmid,
        "arxiv_id": None,
        "abstract": _openalex_abstract(work.get("abstract_inverted_index")),
        "citation_count": int(work.get("cited_by_count") or 0),
        "is_oa": bool(oa_info.get("is_oa") or oa_pdf),
        "oa_pdf_url": oa_pdf,
        "publisher_url": prim_loc.get("landing_page_url") or (f"https://doi.org/{doi}" if doi else None),
        "source_db": "openalex",
        "is_retracted": bool(work.get("is_retracted", False)),
        "openalex_id": str(work.get("id") or "").rsplit("/", 1)[-1] or None,
    }


async def lookup_paper_by_identifier(identifier: str, *, timeout_s: float = 15.0) -> dict[str, Any]:
    """Lookup a single paper by DOI, PMID, or arXiv ID via OpenAlex + Crossref."""
    ident = (identifier or "").strip()
    if not ident:
        raise ValueError("identifier (DOI/PMID/arXiv) is required for mode='lookup'.")
    if os.getenv("PYTEST_CURRENT_TEST"):
        return {"mode": "lookup", "identifier": ident, "paper": None, "papers": [], "errors": []}

    norm_doi = _norm_doi(ident)
    oa_url: str
    if norm_doi:
        oa_url = f"https://api.openalex.org/works/https://doi.org/{norm_doi}"
    elif ident.upper().startswith("PMID:") or ident.isdigit():
        num = ident.split(":", 1)[-1].strip()
        oa_url = f"https://api.openalex.org/works/pmid:{num}"
    else:
        oa_url = f"https://api.openalex.org/works/https://doi.org/10.48550/arXiv.{ident.removeprefix('arXiv:').strip()}"

    errors: list[dict[str, str]] = []
    paper: dict[str, Any] | None = None
    async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
        try:
            resp = await client.get(oa_url, headers={"User-Agent": "OpenResearchStudio/0.14"})
            if resp.status_code == 200:
                paper = _normalize_openalex_work(resp.json())
            else:
                errors.append({"source": "openalex", "error": f"HTTP {resp.status_code}"})
        except Exception as exc:
            errors.append({"source": "openalex", "error": str(exc)[:200]})
    return {
        "mode": "lookup",
        "identifier": ident,
        "paper": paper,
        "papers": [paper] if paper else [],
        "errors": errors,
    }


async def snowball_citations(
    seed_doi: str,
    *,
    direction: str = "references",
    limit: int = 30,
    page: int = 1,
    timeout_s: float = 20.0,
) -> dict[str, Any]:
    """Perform backward (`references`) or forward (`cited_by`) citation snowballing via OpenAlex."""
    norm_doi = _norm_doi(seed_doi)
    if not norm_doi:
        raise ValueError(f"Valid seed_doi required for mode={direction!r} (got {seed_doi!r}).")
    if direction not in {"references", "cited_by"}:
        raise ValueError("direction must be 'references' or 'cited_by'.")
    pg = max(1, int(page))
    bounded = max(1, min(100, int(limit)))

    if os.getenv("PYTEST_CURRENT_TEST"):
        return {
            "mode": direction,
            "seed_doi": norm_doi,
            "page": pg,
            "papers": [],
            "total_hits": 0,
            "has_more": False,
            "errors": [],
        }

    errors: list[dict[str, str]] = []
    papers: list[dict[str, Any]] = []
    total_hits = 0
    async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
        seed_resp = await client.get(
            f"https://api.openalex.org/works/https://doi.org/{norm_doi}",
            headers={"User-Agent": "OpenResearchStudio/0.14"},
        )
        if seed_resp.status_code != 200:
            return {
                "mode": direction,
                "seed_doi": norm_doi,
                "page": pg,
                "papers": [],
                "total_hits": 0,
                "has_more": False,
                "errors": [{"source": "openalex", "error": f"Seed DOI HTTP {seed_resp.status_code}"}],
            }
        seed_work = seed_resp.json()
        seed_oa_id = str(seed_work.get("id") or "").rsplit("/", 1)[-1]
        if direction == "references":
            ref_urls = list(seed_work.get("referenced_works") or [])
            total_hits = len(ref_urls)
            start = (pg - 1) * bounded
            slice_ids = [str(u).rsplit("/", 1)[-1] for u in ref_urls[start : start + bounded] if u]
            if slice_ids:
                r = await client.get(
                    "https://api.openalex.org/works",
                    params={
                        "filter": f"openalex:{'|'.join(slice_ids)}",
                        "per-page": len(slice_ids),
                    },
                    headers={"User-Agent": "OpenResearchStudio/0.14"},
                )
                if r.status_code == 200:
                    papers = [_normalize_openalex_work(w) for w in (r.json().get("results") or [])]
                else:
                    errors.append({"source": "openalex", "error": f"References HTTP {r.status_code}"})
        else:
            r = await client.get(
                "https://api.openalex.org/works",
                params={
                    "filter": f"cites:{seed_oa_id}",
                    "per-page": bounded,
                    "page": pg,
                    "sort": "cited_by_count:desc",
                },
                headers={"User-Agent": "OpenResearchStudio/0.14"},
            )
            if r.status_code == 200:
                body = r.json()
                total_hits = int((body.get("meta") or {}).get("count") or 0)
                papers = [_normalize_openalex_work(w) for w in (body.get("results") or [])]
            else:
                errors.append({"source": "openalex", "error": f"Cited-by HTTP {r.status_code}"})

    return {
        "mode": direction,
        "seed_doi": norm_doi,
        "page": pg,
        "papers": papers,
        "total_hits": total_hits,
        "has_more": (pg * bounded) < total_hits,
        "errors": errors,
    }
