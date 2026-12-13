"""Set-based "why close" (v4.15.0): one target disease against a set of selected diseases.

For every member m of the set the walk-mass trace M2(m, target) is computed (:mod:`app.walk_trace`, built for
v3.2.0 only) and reduced to the share of M2 each shared item carries. The set view then averages those shares
over the members, counting an item that a member does not share as zero, so an item shared by one member
cannot outrank an item shared by all of them. Shares are the computed values; only the ordering is ours.

Every aggregated row carries k of n support (how many members share the item), the mean share, the median and
the range over the members, and the spread of the shares where the item does occur. Rows below the support
floor are kept and flagged (``below_support``) rather than dropped, and they sort after the rows that pass it.

Confidence is derived from five numbers with the fixed thresholds below: support of the top links,
leave-one-out stability of those links, how far the per-member shares spread, the coherence of the set and
the coverage (how many selected diseases had a usable trace). Nothing here is a pair score.

Coherence thresholds are all-pairs quantiles of the DisAtlas score (5-seed mean cosine of the final model) over all
84,766,710 atlas pairs (data/zenodo/model_outputs/cosine_matrix/matrix_meta.json): p95 = 0.354, p99 = 0.631. COH_HIGH is
that p99 and COH_LOW that p95, so "coherent" means the average member pair scores above 99% of atlas pairs and
"heterogeneous" below 95% of them. Built on walk_trace (release training graph; Figure 4 rows for the case pairs).
"""
from __future__ import annotations

CAP = 12                     # most members a set may have; extra members are reported, not silently used
MIN_SUPPORT = 0.3            # an item must be shared by this fraction of the members to reach the top links
LOO_TOP = 5                  # size of the top-links list the leave-one-out check follows
COH_HIGH = 0.63              # p99 of all atlas pairs (cosine): mean member pair above this is coherent
COH_LOW = 0.35               # p95 of all atlas pairs (cosine, 0.354): below this the set is heterogeneous
# confidence rules (all five numbers are returned beside the label)
CONF_SUPPORT_HIGH, CONF_SUPPORT_LOW = 0.7, 0.4        # mean k/n of the top links
CONF_LOO_HIGH, CONF_LOO_LOW = 0.8, 0.5                # fraction of the top links that survive any one drop
CONF_COVER_HIGH, CONF_COVER_LOW = 1.0, 0.5            # fraction of the selected diseases with a usable trace

LEVELS = ("modules", "genes", "neighbours")


def select(ids: list, target: str, cap: int = CAP) -> dict:
    """The members a set request actually uses: canonical ids in the order given, duplicates and the target
    removed, and everything beyond the cap split off (reported to the caller, never silently used)."""
    seen, sel, dup = set(), [], []
    for x in ids:
        x = str(x or "").strip()
        if not x:
            continue
        if x == str(target):
            continue
        if x in seen:
            dup.append(x)
            continue
        seen.add(x); sel.append(x)
    return dict(members=sel[:cap], capped=sel[cap:], duplicates=dup, cap=cap)


def drop_selected(rows: list, ids, key: str = "disease_id") -> list:
    """Rows of a neighbour list with the selected diseases themselves removed (a set is never its own neighbour)."""
    bad = {str(x) for x in (ids or [])}
    return [r for r in rows if str(r.get(key)) not in bad]


def _mean(v):
    return sum(v) / len(v) if v else 0.0


def _median(v):
    if not v:
        return 0.0
    s = sorted(v); m = len(s) // 2
    return float(s[m]) if len(s) % 2 else float(0.5 * (s[m - 1] + s[m]))


def _cv(v):
    """Coefficient of variation (SD / mean) of the values where the item occurs; 0.0 for a single value."""
    if len(v) < 2:
        return 0.0
    mu = _mean(v)
    if mu <= 0:
        return 0.0
    var = sum((x - mu) ** 2 for x in v) / len(v)
    return float(var ** 0.5 / mu)


def member_shares(ranked: dict, member: str, target: str, M2: float = 0.0) -> dict:
    """Per-member share maps from one display_rules.rank_walk_trace output (the trace of member vs target).

    -> dict(modules={item: share}, genes={ENSEMBL id: share}, neighbours={disease id: share}, meta=..., extra=...)
    ``meta`` carries the fields the aggregated row needs (label, type, n_diseases, idf, flags); ``extra`` the
    neighbour-only fields the pair explorer draws (broad-channel fractions and the via-modules of each side).
    ``in_a``/``in_b`` of the trace follow the sorted pair, so they are mapped back to member / target here.
    """
    first_is_member = str(member) <= str(target)
    sh = {k: {} for k in LEVELS}
    meta = {k: {} for k in LEVELS}
    extra = {}
    for key, idf_key in (("modules", "item"), ("genes", "item"), ("neighbours", "neighbour")):
        for r in ranked.get(key) or []:
            i = str(r.get(idf_key))
            sh[key][i] = float(r.get("frac_of_M2") or 0.0)
            in_m, in_t = r.get("in_a"), r.get("in_b")
            if not first_is_member:
                in_m, in_t = in_t, in_m
            meta[key][i] = dict(item=i, type=r.get("type") or ("Neighbour disease" if key == "neighbours" else "Other"),
                                label=r.get("label"), n_diseases=r.get("n_diseases"), idf=r.get("idf"),
                                reactome_infectious=bool(r.get("reactome_infectious")),
                                infectious=bool(r.get("infectious")), hub=bool(r.get("hub")),
                                in_member=in_m, in_target=in_t)
            if key == "neighbours":
                fa, fb = float(r.get("broad_frac_a") or 0.0), float(r.get("broad_frac_b") or 0.0)
                extra[i] = dict(broad_frac_member=fb if not first_is_member else fa,
                                broad_frac_target=fa if not first_is_member else fb,
                                top_modules_member=str(r.get("top_modules_b" if not first_is_member else "top_modules_a") or ""),
                                top_modules_target=str(r.get("top_modules_a" if not first_is_member else "top_modules_b") or ""),
                                share=sh[key][i])
    return dict(member=str(member), modules=sh["modules"], genes=sh["genes"], neighbours=sh["neighbours"],
                meta=meta, extra=extra, M2=float(M2))


def aggregate(per_member: list, idf: dict | None = None, min_support: float = MIN_SUPPORT) -> list:
    """Average one level's share maps over the members, counting a missing item as zero.

    ``per_member``: one {item id: share} dict per member that had a usable trace (n = len(per_member)).
    Rows are ordered by mean share x IDF, with the rows below the support floor last and flagged.
    """
    n = len(per_member)
    if not n:
        return []
    idf = idf or {}
    rows = []
    for i in {k for d in per_member for k in d}:
        vals = [float(d.get(i, 0.0)) for d in per_member]
        present = [v for v in vals if v > 0]
        iv = idf.get(i)
        mean = _mean(vals)
        rows.append(dict(id=i, k=len(present), n=n, support=len(present) / n, mean_share=mean,
                         median_share=_median(vals), min_share=min(vals), max_share=max(vals),
                         spread=_cv(present), idf=iv, score=mean * (iv if iv else 1.0),
                         below_support=(len(present) / n) < min_support))
    rows.sort(key=lambda r: (r["below_support"], -r["score"], r["id"]))
    return rows


CUT_TIE_MAX = 3              # cut_ties() never returns more than this many times the requested top


def cut_ties(rows: list, top: int, max_factor: int = CUT_TIE_MAX) -> list:
    """The first ``top`` rows, extended to the end of the tie group the cut falls inside.

    aggregate() scores are often tied - a curated gene list has a handful of distinct tier weights, so with
    four members a dozen genes can share one score. A plain ``[:top]`` then slices through a tie group, and the
    leave-one-out check counts the reshuffling of equals as instability (measured: stability 0.20 at top=5 and
    0.80 at top=10 for the same four-disease set). Extending to the end of the group measures membership change
    instead of the order of equals. Capped at ``max_factor * top`` rows; rows kept/flagged by the support floor
    are never mixed, since below_support is part of the sort key and of the tie key here.
    """
    if top <= 0 or not rows:
        return []
    if len(rows) <= top:
        return list(rows)

    def key(r):
        return (bool(r.get("below_support")), round(float(r.get("score") or 0.0), 12))

    k0, out = key(rows[top - 1]), list(rows[:top])
    for r in rows[top:max(top, max_factor * top)]:
        if key(r) != k0:
            break
        out.append(r)
    return out


def leave_one_out(per_member: list, idf: dict | None = None, min_support: float = MIN_SUPPORT,
                  top: int = LOO_TOP) -> dict:
    """How stable the top links are: drop each member in turn and count how many of the original top rows stay.

    -> dict(top=[ids], n_top, overlaps=[k per dropped member], min_overlap, mean_overlap, stability)
    ``stability`` is min_overlap / n_top (1.0 = the top list does not depend on any single member).
    """
    base_rows = cut_ties(aggregate(per_member, idf, min_support), top)
    base = [r["id"] for r in base_rows]
    n = len(per_member)
    if not base or n < 2:
        return dict(top=base, n_top=len(base), top_requested=top, overlaps=[], min_overlap=len(base),
                    mean_overlap=float(len(base)), stability=1.0 if base else None)
    ov = []
    for i in range(n):
        rest = [d for j, d in enumerate(per_member) if j != i]
        new = {r["id"] for r in cut_ties(aggregate(rest, idf, min_support), top)}
        ov.append(len(new & set(base)))
    return dict(top=base, n_top=len(base), top_requested=top, overlaps=ov, min_overlap=min(ov),
                mean_overlap=_mean(ov), stability=min(ov) / len(base))


def coherence(mean_pairwise: float | None) -> dict:
    """Label the closeness of the set to itself against the random-pair distribution (see the module docstring)."""
    if mean_pairwise is None:
        return dict(mean_pairwise=None, label=None, heterogeneous=False,
                    text="The closeness of the members to each other could not be computed.",
                    thresholds=dict(coherent=COH_HIGH, heterogeneous=COH_LOW))
    m = float(mean_pairwise)
    lab = "coherent" if m >= COH_HIGH else ("heterogeneous" if m < COH_LOW else "mixed")
    txt = {"coherent": "The members are close to each other (above 99%% of random atlas pairs, %.2f).",
           "mixed": "The members are only partly alike (%.2f, between the 95th and 99th percentile of random atlas pairs).",
           "heterogeneous": "The members are not close to each other (%.2f, below 95%% of random atlas pairs); "
                            "the shared evidence of a mixed set is hard to read, so consider splitting it."}[lab] % m
    return dict(mean_pairwise=m, label=lab, heterogeneous=lab == "heterogeneous", text=txt,
                thresholds=dict(coherent=COH_HIGH, heterogeneous=COH_LOW))


def confidence(top_rows: list, loo: dict, coverage: float, coh: dict,
               cover_word: str = "a usable trace") -> dict:
    """One high / medium / low label from the fixed thresholds at the top of this module, with its numbers."""
    sup = _mean([r["support"] for r in top_rows]) if top_rows else 0.0
    spr = _median([r["spread"] for r in top_rows]) if top_rows else None
    st = loo.get("stability")
    het = bool(coh.get("heterogeneous"))
    num = dict(support_top=sup, n_top=len(top_rows), spread_top=spr, loo_stability=st,
               loo_min_overlap=loo.get("min_overlap"), coverage=coverage,
               coherence=coh.get("mean_pairwise"), coherence_label=coh.get("label"))
    why = []
    if sup >= CONF_SUPPORT_HIGH:
        why.append("the top links are shared by %.0f%% of the members on average" % (100 * sup))
    elif sup < CONF_SUPPORT_LOW:
        why.append("the top links are shared by only %.0f%% of the members on average" % (100 * sup))
    if st is not None:
        if st >= CONF_LOO_HIGH:
            why.append("%d of the %d top links survive dropping any one member" % (loo["min_overlap"], loo["n_top"]))
        elif st < CONF_LOO_LOW:
            why.append("only %d of the %d top links survive dropping any one member" % (loo["min_overlap"], loo["n_top"]))
    if coverage < CONF_COVER_HIGH:
        why.append("%.0f%% of the selected diseases have %s" % (100 * coverage, cover_word))
    if het:
        why.append("the members are not close to each other")
    low = (sup < CONF_SUPPORT_LOW or (st is not None and st < CONF_LOO_LOW) or coverage < CONF_COVER_LOW or het)
    high = (sup >= CONF_SUPPORT_HIGH and (st is None or st >= CONF_LOO_HIGH)
            and coverage >= CONF_COVER_HIGH and not het)
    label = "low" if low else ("high" if high else "medium")
    return dict(label=label, numbers=num, reasons=why,
                rules=dict(support_high=CONF_SUPPORT_HIGH, support_low=CONF_SUPPORT_LOW,
                           loo_high=CONF_LOO_HIGH, loo_low=CONF_LOO_LOW,
                           coverage_high=CONF_COVER_HIGH, coverage_low=CONF_COVER_LOW,
                           coherent=COH_HIGH, heterogeneous=COH_LOW, min_support=MIN_SUPPORT, top=LOO_TOP))


def trace_rows(rows: list, meta: dict, level: str, extra: dict | None = None) -> list:
    """Aggregated rows in the row shape of display_rules.rank_walk_trace, so the pair explorer can build the view.

    The mean share becomes ``frac_of_M2``; the set fields ride along under ``set`` and are re-attached to the
    view model by :func:`annotate`.
    """
    out = []
    for i, r in enumerate(rows, 1):
        m = meta.get(r["id"]) or {}
        d = dict(item=r["id"], label=m.get("label") or r["id"], type=m.get("type") or "Other",
                 level="gene" if level == "genes" else "module", frac_of_M2=r["mean_share"],
                 contribution=r["mean_share"], display_rank=i, n_diseases=m.get("n_diseases"), idf=r.get("idf"),
                 reactome_infectious=bool(m.get("reactome_infectious")), hub=bool(m.get("hub")),
                 infectious=bool(m.get("infectious")), in_a=m.get("in_member"), in_b=m.get("in_target"))
        if level == "neighbours":
            x = (extra or {}).get(r["id"]) or {}
            d.update(neighbour=r["id"], mass=r["mean_share"],
                     broad_frac_a=x.get("broad_frac_member", 0.0), broad_frac_b=x.get("broad_frac_target", 0.0),
                     top_modules_a=x.get("top_modules_member", ""), top_modules_b=x.get("top_modules_target", ""))
        d["set"] = {k: r[k] for k in ("k", "n", "support", "mean_share", "median_share", "min_share", "max_share",
                                      "spread", "below_support")}
        out.append(d)
    return out


def annotate(view: dict, stats: dict) -> dict:
    """Copy the set fields onto every row of a pair-explorer view model, by item id (in place)."""
    def put(lst):
        for x in lst or []:
            s = stats.get(str(x.get("id")))
            if s:
                x["set"] = s
    put(view.get("links"))
    for k in ("modules", "genes", "neighbours"):
        put((view.get("headline") or {}).get(k))
    for c in view.get("categories") or []:
        put(c.get("rows")); put(c.get("rows_share"))
    return view
