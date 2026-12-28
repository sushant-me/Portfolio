#!/usr/bin/env python3
"""Guard the machine-readable entry points for AI answer engines.

Why this exists
---------------
`llms.txt` is the curated map of the site for language models; `llms-full.txt` is
the generated full text of every post and every paper abstract. Both are invisible
when they break. The pages still render, the build still succeeds, and a crawler
that fetches the file gets a 404 or a stale subset — the same silent-failure shape
the sibling check-seo.py exists for.

The specific regression this catches: a new Markdown post lands and `llms-full.txt`
is not regenerated (the route reads the same content directory, so this should be
impossible — which is exactly why it is worth asserting rather than assuming), or
someone forgets the `force-static` export directive and the route disappears from
`out/`.

Checks
------
* `out/llms.txt` exists, names the canonical host, and links to `/llms-full.txt`.
* `out/llms-full.txt` exists, starts with a Markdown title, and contains the
  canonical URL of every post in `content/writing/` and every paper in
  `content/publications.ts`.

Usage
-----
    python3 scripts/check-llms.py
    python3 scripts/check-llms.py --self-test
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out"
BASE = "https://sushantpoudel2028.com.np"


def post_slugs() -> list[str]:
    directory = ROOT / "content" / "writing"
    return sorted(path.stem for path in directory.glob("*.md"))


def paper_slugs() -> list[str]:
    text = (ROOT / "content" / "publications.ts").read_text(encoding="utf-8")
    return sorted(set(re.findall(r'slug:\s*"([^"]+)"', text)))


def audit(
    llms_txt: str | None,
    llms_full: str | None,
    posts: list[str],
    papers: list[str],
) -> list[str]:
    """Pure check over the two files and the expected canonical URLs."""
    problems: list[str] = []

    if llms_txt is None:
        problems.append("out/llms.txt is missing — AI crawlers have no curated summary to read")
    else:
        if BASE not in llms_txt:
            problems.append(f"llms.txt never names the canonical host {BASE}")
        if f"{BASE}/llms-full.txt" not in llms_txt:
            problems.append("llms.txt does not link to llms-full.txt, so the full-text file is undiscoverable")
        if not llms_txt.lstrip().startswith("# "):
            problems.append("llms.txt does not start with a Markdown title")

    if llms_full is None:
        problems.append("out/llms-full.txt is missing — the route did not emit a static file")
        return problems

    if not llms_full.lstrip().startswith("# "):
        problems.append("llms-full.txt does not start with a Markdown title")

    if "## Publications" not in llms_full:
        problems.append("llms-full.txt has no Publications section")
    if "## Writing" not in llms_full:
        problems.append("llms-full.txt has no Writing section")

    for slug in posts:
        url = f"{BASE}/writing/{slug}"
        if url not in llms_full:
            problems.append(f"llms-full.txt is missing the writing post {url}")
    for slug in papers:
        url = f"{BASE}/publications/{slug}"
        if url not in llms_full:
            problems.append(f"llms-full.txt is missing the paper {url}")

    return problems


def self_test() -> int:
    """Feed the audit the defects it exists for and require a hit for each."""
    posts = ["a-post"]
    papers = ["a-paper"]
    good_txt = f"# Sushant Poudel\n\n{BASE}/llms-full.txt\n"
    good_full = (
        "# Sushant Poudel — full text\n\n## Publications\n\n"
        f"{BASE}/publications/a-paper\n\n## Writing\n\n{BASE}/writing/a-post\n"
    )

    cases = [
        ("a compliant pair passes", good_txt, good_full, posts, papers, False),
        ("a missing llms-full.txt is caught", good_txt, None, posts, papers, True),
        ("llms.txt not linking llms-full.txt is caught", "# Sushant Poudel\n", good_full, posts, papers, True),
        (
            "a post missing from llms-full.txt is caught",
            good_txt,
            good_full.replace(f"{BASE}/writing/a-post", f"{BASE}/writing/other"),
            posts,
            papers,
            True,
        ),
        (
            "a paper missing from llms-full.txt is caught",
            good_txt,
            good_full.replace(f"{BASE}/publications/a-paper", ""),
            posts,
            papers,
            True,
        ),
        (
            "a missing Publications section is caught",
            good_txt,
            good_full.replace("## Publications", "## Other"),
            posts,
            papers,
            True,
        ),
    ]

    failures = 0
    for label, txt, full, expected_posts, expected_papers, expect_problem in cases:
        found = bool(audit(txt, full, expected_posts, expected_papers))
        ok = found == expect_problem
        print(f"  {'ok  ' if ok else 'FAIL'}  {label}")
        if not ok:
            failures += 1

    if failures:
        print(f"\n{failures} self-test case(s) behaved wrongly. Do not trust a pass.", file=sys.stderr)
        return 1
    print("\nself-test: every rule fires on the defect it exists for, and a clean pair stays quiet")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()

    if not OUT.is_dir():
        print(f"no build output at {OUT} — run the build first", file=sys.stderr)
        return 1

    llms_txt = (OUT / "llms.txt").read_text(encoding="utf-8") if (OUT / "llms.txt").is_file() else None
    llms_full = (OUT / "llms-full.txt").read_text(encoding="utf-8") if (OUT / "llms-full.txt").is_file() else None
    posts = post_slugs()
    papers = paper_slugs()

    problems = audit(llms_txt, llms_full, posts, papers)
    if problems:
        print(f"{len(problems)} machine-readable discovery problem(s) — refusing to ship:\n", file=sys.stderr)
        for problem in problems:
            print(f"  {problem}", file=sys.stderr)
        return 1

    print(
        f"llms.txt and llms-full.txt emitted; all {len(posts)} posts and {len(papers)} papers "
        f"are present in the full-text file"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
