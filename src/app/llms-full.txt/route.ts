import { getPosts, getPostMarkdown } from "@/lib/writing";
import { PAPERS } from "../../../content/publications";
import { SITE } from "@/lib/site";

/**
 * `/llms-full.txt` — the whole public corpus in one Markdown file.
 *
 * Why this exists next to `public/llms.txt`: llms.txt is the curated map (who
 * this is, canonical profiles, facts with sources, and where to read more).
 * Answer engines that ground on a single fetch need the text itself, not a list
 * of links — and the only way to keep a second copy of 21 posts honest is to
 * generate it from the same committed Markdown and publication records the
 * pages render. Nothing here is copy-pasted prose; a new post or paper appears
 * in this file on the next build with no edit to this route.
 *
 * Deliberately no build timestamp. Two builds of identical content should
 * produce identical bytes: the same reason the sitemap dropped `new Date()`,
 * and the reason this file can be compared across deploys to prove nothing
 * moved. The newest post date is the freshness signal, and it is real.
 *
 * `force-static` is required under `output: 'export'`; the route is written to
 * `out/llms-full.txt` at build time.
 */
export const dynamic = "force-static";

export function GET(): Response {
  const posts = getPosts();
  const newest = posts[0]?.date ?? "";

  const lines: string[] = [
    "# Sushant Poudel — full text for language models",
    "",
    "> Full text of every published writing post and every paper abstract on",
    `> ${SITE}. The curated profile, canonical links and contact details are in`,
    `> [llms.txt](${SITE}/llms.txt).`,
    "",
    "This file is generated at build time from the same Markdown and publication",
    "data the pages render. The canonical host is " + SITE + "; when quoting,",
    'cite the page URL below and the author, "Sushant Poudel".',
    "",
    `Newest post: ${newest} · Writing posts: ${posts.length} · Papers: ${PAPERS.length}`,
    "",
    "---",
    "",
    "## Publications",
    "",
  ];

  for (const p of PAPERS) {
    lines.push(`### ${p.title}`, "");
    lines.push(`Authors: ${p.authors.join(", ")}`);
    lines.push(`Status: ${p.status}`);
    lines.push(`Venue: ${p.venue}`);
    if (p.date) lines.push(`Date: ${p.date}`);
    if (p.doi) lines.push(`DOI: ${p.doi}`);
    if (p.pagination) lines.push(`Pages: ${p.pagination}`);
    lines.push(`Canonical: ${SITE}/publications/${p.slug}`);
    lines.push(`PDF: ${SITE}${p.pdf}`);
    if (p.repo) lines.push(`Repository: ${p.repo}`);
    lines.push(`Reproducibility: ${p.artifact}`);
    lines.push("", `Abstract: ${p.abstract}`, "", "---", "");
  }

  lines.push("## Writing", "");

  for (const meta of posts) {
    const body = getPostMarkdown(meta.slug);
    if (body === null) continue;
    lines.push(`### ${meta.title}`, "");
    lines.push(`Published: ${meta.date}`);
    lines.push(`Canonical: ${SITE}/writing/${meta.slug}`);
    if (meta.summary) lines.push(`Summary: ${meta.summary}`);
    lines.push("", body.trim(), "", "---", "");
  }

  return new Response(lines.join("\n"), {
    headers: { "content-type": "text/markdown; charset=utf-8" },
  });
}
