"""Literature-mined open benchmark dataset discovery.

Scans similar published papers (saved project library + live OpenAlex, Europe PMC,
and arXiv searches) to surface open-source benchmark datasets already used in comparable
work, alongside direct repository links, access tiers, metric/split snippets, and code
availability signals for transparent baseline comparisons.
"""

from __future__ import annotations

import os
import re
from collections.abc import Awaitable, Callable
from typing import Any

from openresearchstudio.studio.literature import search_multi_source

SearchFn = Callable[..., Awaitable[dict[str, Any]]]

# Direct repository URL / accession extractors
_REPO_URL_PATTERNS: tuple[tuple[str, str, str, re.Pattern[str]], ...] = (
    (
        "physionet",
        "PhysioNet",
        "open",
        re.compile(r"https?://(?:www\.)?physionet\.org/content/([a-zA-Z0-9._-]+)", re.I),
    ),
    (
        "openneuro",
        "OpenNeuro",
        "open",
        re.compile(r"https?://(?:www\.)?openneuro\.org/datasets/(ds\d+)", re.I),
    ),
    (
        "uci",
        "UCI ML Repository",
        "open",
        re.compile(r"https?://archive\.ics\.uci\.edu/(?:dataset/\d+/[a-zA-Z0-9._-]+|ml/datasets/[a-zA-Z0-9._-]+)", re.I),
    ),
    (
        "zenodo",
        "Zenodo",
        "open",
        re.compile(r"https?://(?:www\.)?zenodo\.org/records?/(\d+)", re.I),
    ),
    (
        "zenodo_doi",
        "Zenodo",
        "open",
        re.compile(r"\b(10\.5281/zenodo\.\d+)\b", re.I),
    ),
    (
        "huggingface",
        "Hugging Face",
        "open",
        re.compile(r"https?://(?:www\.)?huggingface\.co/datasets/([a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+)", re.I),
    ),
    (
        "kaggle",
        "Kaggle",
        "open_account",
        re.compile(r"https?://(?:www\.)?kaggle\.com/datasets/([a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+)", re.I),
    ),
    (
        "openml",
        "OpenML",
        "open",
        re.compile(r"https?://(?:www\.)?openml\.org/d/(\d+)", re.I),
    ),
    (
        "dryad",
        "Dryad",
        "open",
        re.compile(r"https?://(?:www\.)?datadryad\.org/stash/dataset/([^\s,);\"']+)", re.I),
    ),
    (
        "figshare",
        "Figshare",
        "open",
        re.compile(r"https?://(?:www\.)?figshare\.com/(?:articles|ndownloader)/[^\s,);\"']+", re.I),
    ),
    (
        "osf",
        "OSF",
        "open",
        re.compile(r"https?://osf\.io/([a-zA-Z0-9]{5,})(?:/|\b)", re.I),
    ),
    (
        "dataverse",
        "Harvard Dataverse",
        "open",
        re.compile(r"https?://dataverse\.harvard\.edu/dataset\.xhtml\?persistentId=([^\s,);\"']+)", re.I),
    ),
    (
        "synapse",
        "Synapse",
        "open_account",
        re.compile(r"https?://(?:www\.)?synapse\.org/(?:#!Synapse:)?(syn\d+)", re.I),
    ),
    (
        "geo",
        "NCBI GEO",
        "open",
        re.compile(r"\b(GSE\d{4,7})\b"),
    ),
)

_GITHUB_URL_RE = re.compile(r"https?://(?:www\.)?github\.com/([a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+)", re.I)
_DATA_CUE_RE = re.compile(r"\b(dataset|data|benchmark|corpus|cohort|database|repository)\b", re.I)

# Curated verified biomedical & ML benchmark registry
# (dataset_key, name, registry, url, access_type, modality, pattern)
_BENCHMARK_REGISTRY: tuple[tuple[str, str, str, str, str, str, re.Pattern[str]], ...] = (
    # Neurology / Movement / Voice / Gait
    ("uci-parkinsons", "UCI Parkinson's Voice Dataset", "UCI ML Repository", "https://archive.ics.uci.edu/dataset/174/parkinsons", "open", "voice/clinical", re.compile(r"\b(uci\s+parkinson(?:'s|s)?(?:\s+voice)?|oxford\s+parkinson(?:'s|s)?\s+disease\s+detection|little\s+et\s+al\.?\s+parkinson)\b", re.I)),
    ("uci-parkinsons-telemonitoring", "Parkinson's Telemonitoring (UCI)", "UCI ML Repository", "https://archive.ics.uci.edu/dataset/189/parkinsons+telemonitoring", "open", "voice/clinical", re.compile(r"\bparkinson(?:'s|s)?\s+telemonitoring\b", re.I)),
    ("ppmi", "PPMI (Parkinson's Progression Markers Initiative)", "MJFF PPMI", "https://www.ppmi-info.org/access-data-specimens/download-data", "credentialed", "multimodal/neurology", re.compile(r"\b(ppmi|parkinson(?:'s|s)?\s+progression\s+markers\s+initiative)\b", re.I)),
    ("physionet-gaitpdb", "PhysioNet Gait in Parkinson's Disease (gaitpdb)", "PhysioNet", "https://physionet.org/content/gaitpdb/1.0.0/", "open", "gait/sensors", re.compile(r"\b(gaitpdb|gait\s+in\s+parkinson(?:'s|s)?\s+disease)\b", re.I)),
    ("daphnet-fog", "Daphnet Freezing of Gait", "UCI ML Repository", "https://archive.ics.uci.edu/dataset/245/daphnet+freezing+of+gait", "open", "wearable/IMU", re.compile(r"\bdaphnet(?:\s+freezing\s+of\s+gait|\s+fog)?\b", re.I)),
    ("mpower", "mPower Parkinson's Study", "Synapse", "https://www.synapse.org/#!Synapse:syn4993293", "open_account", "mobile/voice/tapping", re.compile(r"\bmpower\b", re.I)),
    ("pamap2", "PAMAP2 Physical Activity Monitoring", "UCI ML Repository", "https://archive.ics.uci.edu/dataset/231/pamap2+physical+activity+monitoring", "open", "wearable/IMU", re.compile(r"\bpamap2\b", re.I)),
    ("wisdm", "WISDM Activity Recognition", "UCI ML Repository", "https://archive.ics.uci.edu/dataset/507/wisdm+smartphone+and+smartwatch+activity+and+biometrics+dataset", "open", "wearable/IMU", re.compile(r"\bwisdm\b", re.I)),
    ("uci-har", "UCI Human Activity Recognition (HAR)", "UCI ML Repository", "https://archive.ics.uci.edu/dataset/240/human+activity+recognition+using+smartphones", "open", "wearable/IMU", re.compile(r"\buci[\s-]har\b", re.I)),
    ("capture-24", "Capture-24 Accelerometry", "ORA / Oxford", "https://ora.ox.ac.uk/objects/uuid:99d7c092-d865-4a19-b096-cc16440cd001", "open", "wearable/accelerometry", re.compile(r"\bcapture[\s-]24\b", re.I)),
    # Biosignals / Electrophysiology / ICU
    ("mit-bih", "MIT-BIH Arrhythmia Database", "PhysioNet", "https://physionet.org/content/mitdb/1.0.0/", "open", "ECG", re.compile(r"\bmit[\s-]bih(?:\s+arrhythmia)?\b", re.I)),
    ("ptb-xl", "PTB-XL ECG Dataset", "PhysioNet", "https://physionet.org/content/ptb-xl/1.0.3/", "open", "ECG", re.compile(r"\bptb[\s-]xl\b", re.I)),
    ("chb-mit", "CHB-MIT Scalp EEG Database", "PhysioNet", "https://physionet.org/content/chbmit/1.0.0/", "open", "EEG", re.compile(r"\bchb[\s-]mit\b", re.I)),
    ("tuh-eeg", "Temple University Hospital EEG Corpus (TUH/TUAB/TUSZ)", "TUH NEDP", "https://isip.piconepress.com/projects/nedc/html/tuh_eeg/", "open_account", "EEG", re.compile(r"\b(tuh[\s-]eeg|tuab|tusz|temple\s+university\s+(?:hospital\s+)?eeg)\b", re.I)),
    ("sleep-edf", "Sleep-EDF Database", "PhysioNet", "https://physionet.org/content/sleep-edfx/1.0.0/", "open", "PSG/EEG", re.compile(r"\bsleep[\s-]edfx?\b", re.I)),
    ("shhs", "Sleep Heart Health Study (SHHS)", "NSRR", "https://sleepdata.org/datasets/shhs", "credentialed", "PSG/sleep", re.compile(r"\b(shhs|sleep\s+heart\s+health\s+study)\b", re.I)),
    ("ninapro", "Ninapro sEMG Database", "Ninapro / Idiap", "https://ninapro.hevs.ch/", "open_account", "sEMG/kinematics", re.compile(r"\bninapro\b", re.I)),
    ("bci-comp-iv", "BCI Competition IV", "BNCI Horizon", "https://www.bbci.de/competition/iv/", "open", "EEG/BCI", re.compile(r"\bbci\s+competition\s+(?:iv|4)\b", re.I)),
    ("deap", "DEAP Emotion EEG Dataset", "Queen Mary Univ.", "https://www.eecs.qmul.ac.uk/mmv/datasets/deap/", "credentialed", "EEG/physiology", re.compile(r"\bdeap\s+(?:dataset|database|eeg)\b", re.I)),
    ("seed-eeg", "SEED Emotion EEG Dataset", "SJTU BCMI", "https://bcmi.sjtu.edu.cn/home/seed/", "open_account", "EEG", re.compile(r"\bseed[\s-]?(?:iv|v|eeg)?\s+(?:dataset|database|corpus)\b", re.I)),
    ("mimic-iv", "MIMIC-IV Clinical Database", "PhysioNet", "https://physionet.org/content/mimiciv/", "credentialed", "EHR/ICU", re.compile(r"\bmimic[\s-](?:iv|4)\b", re.I)),
    ("mimic-iii", "MIMIC-III Clinical Database", "PhysioNet", "https://physionet.org/content/mimiciii/1.4/", "credentialed", "EHR/ICU", re.compile(r"\bmimic[\s-](?:iii|3)\b", re.I)),
    ("mimic-cxr", "MIMIC-CXR Chest X-Ray", "PhysioNet", "https://physionet.org/content/mimic-cxr/2.1.0/", "credentialed", "imaging/X-ray", re.compile(r"\bmimic[\s-]cxr\b", re.I)),
    ("eicu-crd", "eICU Collaborative Research Database", "PhysioNet", "https://physionet.org/content/eicu-crd/2.0/", "credentialed", "EHR/ICU", re.compile(r"\beicu(?:[\s-]crd)?\b", re.I)),
    # Imaging & Omics
    ("brats", "BraTS Brain Tumor Segmentation", "Synapse / CBICA", "https://www.synapse.org/#!Synapse:syn51156910", "open_account", "imaging/MRI", re.compile(r"\bbrats(?:\s*20\d{2})?\b", re.I)),
    ("adni", "ADNI (Alzheimer's Disease Neuroimaging Initiative)", "LONI IDA", "https://adni.loni.usc.edu/", "credentialed", "imaging/clinical", re.compile(r"\badni\b", re.I)),
    ("oasis", "OASIS Brain MRI Dataset", "OASIS / XNAT", "https://www.oasis-brains.org/", "open_account", "imaging/MRI", re.compile(r"\boasis[\s-]?(?:1|2|3|4)?\s+(?:brain|mri|dataset|cohort)\b", re.I)),
    ("abide", "ABIDE Autism Brain Imaging", "NITRC / PCP", "https://fcon_1000.projects.nitrc.org/indi/abide/", "open", "imaging/fMRI", re.compile(r"\babide(?:\s+(?:i|ii|1|2))?\b", re.I)),
    ("chexpert", "CheXpert Chest Radiographs", "Stanford AIMI", "https://stanfordmlgroup.github.io/competitions/chexpert/", "open_account", "imaging/X-ray", re.compile(r"\bchexpert\b", re.I)),
    ("chestxray14", "NIH ChestX-ray14", "NIH Box / Kaggle", "https://nihcc.app.box.com/v/ChestXray-NIHCC", "open", "imaging/X-ray", re.compile(r"\b(?:chestx[\s-]?ray14|nih\s+chest\s+x[\s-]?ray)\b", re.I)),
    ("isic", "ISIC Skin Lesion Archive", "ISIC", "https://www.isic-archive.com/", "open", "imaging/dermoscopy", re.compile(r"\bisic(?:\s*20\d{2})?\s+(?:archive|dataset|challenge|skin)\b", re.I)),
    ("ham10000", "HAM10000 Dermoscopy Dataset", "Harvard Dataverse", "https://dataverse.harvard.edu/dataset.xhtml?persistentId=doi:10.7910/DVN/DBW86T", "open", "imaging/dermoscopy", re.compile(r"\bham10000\b", re.I)),
    ("tcga", "The Cancer Genome Atlas (TCGA)", "NCI GDC", "https://portal.gdc.cancer.gov/", "open", "omics/pathology", re.compile(r"\btcga\b", re.I)),
    ("uk-biobank", "UK Biobank", "UK Biobank", "https://www.ukbiobank.ac.uk/", "credentialed", "biobank/multimodal", re.compile(r"\buk\s+biobank\b", re.I)),
    ("medmnist", "MedMNIST v2", "Zenodo / GitHub", "https://medmnist.com/", "open", "imaging/benchmark", re.compile(r"\bmedmnist\b", re.I)),
    ("camelyon16", "CAMELYON16 / 17 Histopathology", "Grand Challenge", "https://camelyon17.grand-challenge.org/", "open", "imaging/pathology", re.compile(r"\bcamelyon(?:16|17)\b", re.I)),
    # General Biomedical NLP & Tabular Benchmarks
    ("pubmedqa", "PubMedQA", "Hugging Face / GitHub", "https://huggingface.co/datasets/qiaojin/PubMedQA", "open", "NLP/biomed", re.compile(r"\bpubmedqa\b", re.I)),
    ("bioasq", "BioASQ Biomedical QA", "BioASQ", "http://bioasq.org/", "open_account", "NLP/biomed", re.compile(r"\bbioasq\b", re.I)),
    ("wisconsin-bc", "Breast Cancer Wisconsin (Diagnostic)", "UCI ML Repository", "https://archive.ics.uci.edu/dataset/17/breast+cancer+wisconsin+diagnostic", "open", "tabular/clinical", re.compile(r"\bwisconsin\s+breast\s+cancer|breast\s+cancer\s+wisconsin\b", re.I)),
    ("uci-heart", "UCI Heart Disease (Cleveland)", "UCI ML Repository", "https://archive.ics.uci.edu/dataset/45/heart+disease", "open", "tabular/clinical", re.compile(r"\b(?:uci\s+heart\s+disease|cleveland\s+heart\s+disease)\b", re.I)),
    ("pima-diabetes", "Pima Indians Diabetes", "Kaggle / OpenML", "https://www.openml.org/d/37", "open", "tabular/clinical", re.compile(r"\bpima\s+(?:indians?\s+)?diabetes\b", re.I)),
)

# Heuristic phrase extractor for uncatalogued named datasets
_NAMED_PHRASE_RE = re.compile(
    r"\b([A-Z][A-Za-z0-9-]{2,}(?:\s+[A-Z0-9][A-Za-z0-9-]{1,}){0,3})\s+(dataset|benchmark|corpus|database)\b"
)
_GENERIC_PHRASE_STOPWORDS = frozenset(
    {
        "this",
        "these",
        "that",
        "the",
        "our",
        "their",
        "each",
        "public",
        "private",
        "clinical",
        "synthetic",
        "large",
        "small",
        "new",
        "proposed",
        "open",
        "original",
        "training",
        "validation",
        "test",
        "testing",
        "full",
        "benchmark",
        "independent",
        "external",
        "internal",
        "multicenter",
        "multi-center",
        "entire",
        "resulting",
        "existing",
        "available",
        "standard",
        "collected",
        "retrospective",
        "prospective",
        "real-world",
    }
)

_METRIC_SENTENCE_RE = re.compile(
    r"(?:AUROC|AUC|accuracy|F1(?:-score)?|RMSE|MAE|ICC|sensitivity|specificity|Dice|LOSO|"
    r"leave-one-subject(?:-out)?|GroupKFold|\d+-fold\s+cross[\s-]validation)",
    re.I,
)
_HAS_NUMBER_RE = re.compile(r"\d")


def _norm_paper_key(paper: dict[str, Any]) -> str:
    doi = str(paper.get("doi") or "").strip().lower()
    if doi:
        return f"doi:{doi}"
    pmid = str(paper.get("pmid") or "").strip()
    if pmid:
        return f"pmid:{pmid}"
    title_norm = re.sub(r"[^a-z0-9]", "", str(paper.get("title") or "").lower())[:64]
    return f"title:{title_norm}"


def _extract_metric_snippets(text: str, *, limit: int = 3) -> list[str]:
    if not text:
        return []
    snippets: list[str] = []
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        s = sentence.strip()
        if len(s) < 15:
            continue
        if _METRIC_SENTENCE_RE.search(s) and _HAS_NUMBER_RE.search(s):
            clean = s if len(s) <= 180 else f"{s[:177]}..."
            if clean not in snippets:
                snippets.append(clean)
        if len(snippets) >= limit:
            break
    return snippets


def _extract_code_urls(text: str) -> list[str]:
    urls: list[str] = []
    for m in _GITHUB_URL_RE.finditer(text or ""):
        slug = m.group(1).rstrip(".,);]")
        full = f"https://github.com/{slug}"
        if full not in urls:
            urls.append(full)
    return urls[:3]


def _extract_datasets_from_text(text: str) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    if not text:
        return found

    # Layer 1: Direct URL & accession extraction
    for kind, registry, access, pat in _REPO_URL_PATTERNS:
        for m in pat.finditer(text):
            raw_match = m.group(0).rstrip(".,);]")
            ident = m.group(1).rstrip(".,);]") if m.lastindex else raw_match
            if kind == "zenodo_doi":
                rec_id = ident.rsplit(".", 1)[-1]
                key = f"zenodo:{rec_id}"
                url = f"https://zenodo.org/records/{rec_id}"
                name = f"Zenodo Dataset {rec_id}"
            elif kind == "geo":
                key = f"geo:{ident.upper()}"
                url = f"https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc={ident.upper()}"
                name = f"NCBI GEO {ident.upper()}"
            elif kind == "physionet":
                key = f"physionet:{ident.lower()}"
                url = f"https://physionet.org/content/{ident}/"
                name = f"PhysioNet {ident}"
            elif kind == "openneuro":
                key = f"openneuro:{ident.lower()}"
                url = f"https://openneuro.org/datasets/{ident}"
                name = f"OpenNeuro {ident}"
            elif kind == "openml":
                key = f"openml:{ident}"
                url = f"https://www.openml.org/d/{ident}"
                name = f"OpenML #{ident}"
            elif kind == "huggingface":
                key = f"hf:{ident.lower()}"
                url = f"https://huggingface.co/datasets/{ident}"
                name = f"HF: {ident}"
            elif kind == "kaggle":
                key = f"kaggle:{ident.lower()}"
                url = f"https://www.kaggle.com/datasets/{ident}"
                name = f"Kaggle: {ident}"
            elif kind == "zenodo":
                key = f"zenodo:{ident}"
                url = f"https://zenodo.org/records/{ident}"
                name = f"Zenodo Dataset {ident}"
            elif kind == "osf":
                key = f"osf:{ident.lower()}"
                url = f"https://osf.io/{ident}/"
                name = f"OSF Project {ident}"
            elif kind == "synapse":
                key = f"synapse:{ident.lower()}"
                url = f"https://www.synapse.org/#!Synapse:{ident}"
                name = f"Synapse {ident}"
            else:
                key = f"{kind}:{re.sub(r'[^a-z0-9]+', '-', raw_match.lower())[:48]}"
                url = raw_match
                name = f"{registry} ({ident[:32]})"

            if key not in seen_keys:
                seen_keys.add(key)
                found.append(
                    {
                        "dataset_key": key,
                        "name": name,
                        "registry": registry,
                        "url": url,
                        "access_type": access,
                        "modality": "linked-repository",
                        "source_confidence": "direct_url",
                        "lookup_query": name,
                    }
                )

    # GitHub URL accompanied by data/benchmark cues
    if _DATA_CUE_RE.search(text):
        for gh_url in _extract_code_urls(text):
            repo_slug = gh_url.removeprefix("https://github.com/").lower()
            key = f"github:{repo_slug}"
            if key not in seen_keys:
                seen_keys.add(key)
                found.append(
                    {
                        "dataset_key": key,
                        "name": f"GitHub: {gh_url.removeprefix('https://github.com/')}",
                        "registry": "GitHub",
                        "url": gh_url,
                        "access_type": "open",
                        "modality": "code+data-repo",
                        "source_confidence": "direct_url",
                        "lookup_query": repo_slug,
                    }
                )

    # Layer 2: Curated verified benchmark registry
    for dkey, name, registry, url, access, modality, pat in _BENCHMARK_REGISTRY:
        if pat.search(text) and dkey not in seen_keys:
            seen_keys.add(dkey)
            found.append(
                {
                    "dataset_key": dkey,
                    "name": name,
                    "registry": registry,
                    "url": url,
                    "access_type": access,
                    "modality": modality,
                    "source_confidence": "verified_registry",
                    "lookup_query": name,
                }
            )

    # Layer 3: Fallback heuristic phrase extraction (unverified URL)
    if len(found) < 2:
        for m in _NAMED_PHRASE_RE.finditer(text):
            head = m.group(1).strip()
            noun = m.group(2).lower()
            tokens = [t.lower().strip("-.") for t in head.split()]
            if not tokens or all(t in _GENERIC_PHRASE_STOPWORDS for t in tokens):
                continue
            if tokens[0] in _GENERIC_PHRASE_STOPWORDS:
                head = " ".join(head.split()[1:]).strip()
            if len(head) < 3 or len(head) > 48:
                continue
            slug = re.sub(r"[^a-z0-9]+", "-", head.lower()).strip("-")
            if not slug or any(slug in existing for existing in seen_keys):
                continue
            key = f"named:{slug}"
            if key in seen_keys:
                continue
            seen_keys.add(key)
            found.append(
                {
                    "dataset_key": key,
                    "name": f"{head} {noun}",
                    "registry": "Mentioned in paper",
                    "url": None,
                    "access_type": "unverified",
                    "modality": "unknown",
                    "source_confidence": "phrase_heuristic",
                    "lookup_query": f"{head} {noun} download",
                }
            )
            if len(found) >= 6:
                break

    return found


def _build_comparison_note(access_type: str, paper_count: int, code_count: int) -> str:
    prefix = (
        f"Shared across {paper_count} similar paper(s). "
        if paper_count > 1
        else "Used in 1 matched paper. "
    )
    access_msg = {
        "open": "Public download available; ideal for reproducible benchmarking.",
        "open_account": "Requires free portal registration/account before downloading.",
        "credentialed": "Credentialed / DUA access required (human download + restricted-phi check).",
        "unverified": "Verify official host URL and license before downloading.",
    }.get(access_type, "")
    code_msg = (
        f" {code_count} paper(s) link a GitHub repo for possible Tier 1 replication."
        if code_count > 0
        else " No code repo detected in abstracts — compare via Tier 2 re-implementation or Tier 3 audited reported numbers with split/leakage disclosure."
    )
    return f"{prefix}{access_msg}{code_msg}".strip()


_ACCESS_RANK = {"open": 0, "open_account": 1, "credentialed": 2, "unverified": 3}


async def mine_literature_datasets(
    topic: str = "",
    *,
    saved_papers: list[dict[str, Any]] | None = None,
    limit_per_source: int = 8,
    timeout_s: float = 10.0,
    search_fn: SearchFn | None = None,
) -> dict[str, Any]:
    """Mine open benchmark datasets mentioned in similar papers and saved project literature."""
    clean_topic = topic.strip()
    papers_by_key: dict[str, dict[str, Any]] = {}
    errors: list[dict[str, str]] = []
    saved_count = 0

    for sp in saved_papers or []:
        saved_count += 1
        k = _norm_paper_key(sp)
        papers_by_key[k] = {**sp, "from_saved_library": True}

    active_search = search_fn or search_multi_source
    live_allowed = bool(clean_topic) and (search_fn is not None or not os.getenv("PYTEST_CURRENT_TEST"))
    queries_run: list[str] = []

    if live_allowed:
        queries_run.append(clean_topic)
        try:
            res = await active_search(
                clean_topic,
                limit_per_source=limit_per_source,
                timeout_s=timeout_s,
            )
            errors.extend(res.get("errors") or [])
            for p in res.get("papers") or []:
                k = _norm_paper_key(p)
                if k not in papers_by_key:
                    papers_by_key[k] = {**p, "from_saved_library": False}
        except Exception as exc:
            errors.append({"source": "literature_search", "error": str(exc)[:180]})

        # Count papers with hits; run one focused follow-up query if sparse
        matched_so_far = sum(
            1
            for p in papers_by_key.values()
            if _extract_datasets_from_text(f"{p.get('title', '')} {p.get('abstract', '')}")
        )
        if matched_so_far < 4 and "dataset" not in clean_topic.lower() and "benchmark" not in clean_topic.lower():
            followup = f"{clean_topic} dataset benchmark"
            queries_run.append(followup)
            try:
                res2 = await active_search(
                    followup,
                    limit_per_source=min(6, limit_per_source),
                    timeout_s=timeout_s,
                )
                errors.extend(res2.get("errors") or [])
                for p in res2.get("papers") or []:
                    k = _norm_paper_key(p)
                    if k not in papers_by_key:
                        papers_by_key[k] = {**p, "from_saved_library": False}
            except Exception as exc:
                errors.append({"source": "literature_followup", "error": str(exc)[:180]})

    # Aggregate datasets across all unique papers
    grouped: dict[str, dict[str, Any]] = {}
    papers_with_hits = 0

    for paper in papers_by_key.values():
        text = f"{paper.get('title') or ''} {paper.get('abstract') or ''}".strip()
        ds_hits = _extract_datasets_from_text(text)
        if not ds_hits:
            continue
        papers_with_hits += 1
        code_urls = _extract_code_urls(text)
        snippets = _extract_metric_snippets(str(paper.get("abstract") or ""))
        paper_ref = {
            "title": paper.get("title") or "Untitled",
            "year": paper.get("year"),
            "venue": paper.get("venue") or "",
            "doi": paper.get("doi"),
            "pmid": paper.get("pmid"),
            "citation_count": int(paper.get("citation_count") or 0),
            "publisher_url": paper.get("publisher_url") or (f"https://doi.org/{paper['doi']}" if paper.get("doi") else ""),
            "from_saved_library": bool(paper.get("from_saved_library")),
            "code_urls": code_urls,
            "code_url_detected": bool(code_urls),
            "metric_snippets": snippets,
        }

        for hit in ds_hits:
            dkey = hit["dataset_key"]
            bucket = grouped.get(dkey)
            if bucket is None:
                bucket = {
                    **hit,
                    "papers": [],
                    "paper_count": 0,
                    "total_citations": 0,
                    "code_available_papers": 0,
                }
                grouped[dkey] = bucket
            bucket["papers"].append(paper_ref)
            bucket["paper_count"] += 1
            bucket["total_citations"] += paper_ref["citation_count"]
            if paper_ref["code_url_detected"]:
                bucket["code_available_papers"] += 1

    datasets: list[dict[str, Any]] = []
    for bucket in grouped.values():
        bucket["papers"].sort(
            key=lambda pr: (-(pr.get("citation_count") or 0), -(pr.get("year") or 0))
        )
        bucket["comparison_note"] = _build_comparison_note(
            str(bucket["access_type"]),
            int(bucket["paper_count"]),
            int(bucket["code_available_papers"]),
        )
        if bucket["access_type"] in {"credentialed", "open_account"}:
            bucket["agent_handoff_hint"] = (
                "Portal requires login, DUA, or anti-bot verification — if automated access is blocked, "
                "call studio__request_human_action(kind='dataset_download', target_url=...) rather than bypassing."
            )
        datasets.append(bucket)

    datasets.sort(
        key=lambda d: (
            -int(d["paper_count"]),
            _ACCESS_RANK.get(str(d["access_type"]), 9),
            -int(d["total_citations"]),
        )
    )

    return {
        "topic": clean_topic,
        "queries_run": queries_run,
        "papers_analyzed": len(papers_by_key),
        "saved_papers_scanned": saved_count,
        "papers_with_datasets": papers_with_hits,
        "datasets": datasets,
        "errors": errors,
    }
