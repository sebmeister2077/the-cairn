"""Estimate "real users" by merging API keys, fingerprints and IPs.

Pure functions (no DB) so the merge rules are unit-testable. Rules:

* An API key and a fingerprint seen on the same request belong to the same
  person (``k:<key>`` ↔ ``f:<fp>``).
* Two fingerprints sharing the coarse hardware digest *and* an IP hash are the
  same browser whose canvas/audio was randomised (Brave, Safari, …).
* An IP alone never links anything — households, offices and CGNAT share IPs.
  Anonymous IP-only activity is counted as its own identity only if no
  identified (key / fingerprint) activity came from that IP in the same
  bucket; otherwise it's assumed to belong to one of those identities.

Results are estimates: identical devices can collide, and switching browsers
or a privacy browser on a new IP still looks like a new person.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Dict, Hashable, Iterable, List, Optional, Set, Tuple


class UnionFind:
    def __init__(self) -> None:
        self._parent: Dict[str, str] = {}

    def find(self, node: str) -> str:
        parent = self._parent.setdefault(node, node)
        if parent == node:
            return node
        root = node
        while self._parent[root] != root:
            root = self._parent[root]
        while self._parent[node] != root:
            self._parent[node], node = root, self._parent[node]
        return root

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            # Deterministic root choice keeps output stable across runs.
            if rb < ra:
                ra, rb = rb, ra
            self._parent[rb] = ra

    def nodes(self) -> List[str]:
        return list(self._parent)


# (api_key_id, fp_hash, fp_hw_hash, ip_hash) — any element may be None / "".
LinkRow = Tuple[Optional[str], Optional[str], Optional[str], Optional[str]]
# (bucket, api_key_id, fp_hash, ip_hash)
ActivityRow = Tuple[Hashable, Optional[str], Optional[str], Optional[str]]


def build_links(rows: Iterable[LinkRow]) -> UnionFind:
    uf = UnionFind()
    hw_ip_first: Dict[Tuple[str, str], str] = {}
    for key, fp, fp_hw, ip in rows:
        if fp:
            fnode = f"f:{fp}"
            uf.find(fnode)
            if key:
                uf.union(f"k:{key}", fnode)
            if fp_hw and ip:
                first = hw_ip_first.setdefault((fp_hw, ip), fnode)
                if first != fnode:
                    uf.union(first, fnode)
        elif key:
            uf.find(f"k:{key}")
    return uf


def _node(key: Optional[str], fp: Optional[str]) -> Optional[str]:
    if key:
        return f"k:{key}"
    if fp:
        return f"f:{fp}"
    return None


def count_identities(activity: Iterable[ActivityRow], uf: UnionFind) -> Dict[Hashable, Dict[str, int]]:
    """Per bucket: distinct keys, ips, fingerprints and merged identities."""
    keys: Dict[Hashable, Set[str]] = defaultdict(set)
    ips: Dict[Hashable, Set[str]] = defaultdict(set)
    fps: Dict[Hashable, Set[str]] = defaultdict(set)
    roots: Dict[Hashable, Set[str]] = defaultdict(set)
    identified_ips: Dict[Hashable, Set[str]] = defaultdict(set)
    anon_ips: Dict[Hashable, Set[str]] = defaultdict(set)

    for bucket, key, fp, ip in activity:
        if key:
            keys[bucket].add(key)
        if fp:
            fps[bucket].add(fp)
        if ip:
            ips[bucket].add(ip)
        node = _node(key, fp)
        if node is not None:
            # A row carrying both a key and a fp is itself a link.
            if key and fp:
                uf.union(f"k:{key}", f"f:{fp}")
            if ip:
                identified_ips[bucket].add(ip)
            # Root resolution is deferred: later unions may still change roots.
            roots[bucket].add(node)
        elif ip:
            anon_ips[bucket].add(ip)

    out: Dict[Hashable, Dict[str, int]] = {}
    for bucket in set(keys) | set(ips) | set(fps) | set(roots):
        merged_roots = {uf.find(n) for n in roots[bucket]}
        out[bucket] = {
            "keys": len(keys[bucket]),
            "ips": len(ips[bucket]),
            "fingerprints": len(fps[bucket]),
            "merged": len(merged_roots) + len(anon_ips[bucket] - identified_ips[bucket]),
        }
    return out


def multi_key_clusters(uf: UnionFind, limit: int = 20) -> List[Dict[str, Any]]:
    """Clusters containing more than one API key, largest first."""
    members: Dict[str, Dict[str, Set[str]]] = defaultdict(lambda: {"keys": set(), "fps": set()})
    for node in uf.nodes():
        kind, _, value = node.partition(":")
        bag = members[uf.find(node)]
        if kind == "k":
            bag["keys"].add(value)
        elif kind == "f":
            bag["fps"].add(value)
    clusters = [
        {"api_key_ids": sorted(m["keys"]), "fingerprints": sorted(m["fps"])}
        for m in members.values()
        if len(m["keys"]) > 1
    ]
    clusters.sort(key=lambda c: (-len(c["api_key_ids"]), c["api_key_ids"]))
    return clusters[:limit]
