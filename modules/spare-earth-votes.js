import "dotenv/config";
import supabase from "../supabase/client.js";

// ─── SPARE EARTH — A / B VOTES ───────────────────────────────────────────────
// A story-series episode ends on a vote: comment A or B. The next episode follows
// the winner. This module reads the comments on recently posted reels, counts the
// votes, and saves the numbers on the reel's `scheduled_reels` row:
//   votes_a, votes_b, comments_count, votes_at
//
// The build that writes the next episode has no Instagram key. It only reads
// these columns. Nothing here posts, replies or deletes. Read-only on Instagram.

const TABLE = "scheduled_reels";
const GRAPH = "https://graph.instagram.com/v22.0";
const WINDOW_MS = 4 * 24 * 60 * 60 * 1000;   // count votes for 4 days after posting
const MAX_PAGES = 20;                        // 50 comments a page

// Words that mean the letter before them is a vote and not the word "a".
const A_FOLLOWERS = new Set([
  "for", "because", "bc", "cuz", "cause", "all", "obviously", "definitely", "duh", "is",
  "please", "pls", "plz", "100", "no", "easy", "easily", "always", "every", "ofc", "of", "lol",
]);

// Pure: which way does one comment vote? "a", "b" or null.
// Counts: "A", "b!!", "B for sure", "Option A", "team b", "A because he is a kid".
// Does not count: "a great video" (the word, not a vote), "ab", "maybe".
export function voteOf(text) {
  const t = String(text ?? "").toLowerCase().replace(/[‘’]/g, "'").trim();
  if (!t) return null;
  const named = /\b(?:option|choice|team|vote|voting|voted|pick|picking|choose|choosing|answer|go with|going with|say|saying)\s*(?:is|for)?\s*[:\-]?\s*\(?([ab])\)?(?![a-z0-9])/.exec(t);
  if (named) return named[1];
  const lead = /^[^a-z0-9]*\(?([ab])\)?(?![a-z0-9'])(.*)$/s.exec(t);
  if (!lead) return null;
  const rest = lead[2].replace(/^[^a-z0-9]+/, "");
  if (!rest) return lead[1];                       // just the letter, maybe with emoji
  if (lead[1] === "b") return "b";                 // "b ..." is never an ordinary word
  return A_FOLLOWERS.has(rest.split(/[^a-z0-9]+/)[0]) ? "a" : null;
}

// Pure: count votes. One vote per person when names are known (their last one wins).
export function tallyVotes(comments) {
  const byUser = new Map();
  let a = 0, b = 0, anon = 0;
  for (const c of comments ?? []) {
    const v = voteOf(c?.text);
    if (!v) continue;
    if (c.username) byUser.set(c.username, v);
    else { anon++; if (v === "a") a++; else b++; }
  }
  for (const v of byUser.values()) { if (v === "a") a++; else b++; }
  return { a, b, voters: byUser.size + anon };
}

async function readComments(mediaId) {
  const out = [];
  let url = `${GRAPH}/${mediaId}/comments?fields=id,text,username,timestamp&limit=50`;
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${process.env.INSTAGRAM_ACCESS_TOKEN}` },
      signal: AbortSignal.timeout(20000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error?.message ?? `comments read failed: ${res.status}`);
    out.push(...(json.data ?? []));
    url = json.paging?.next ?? null;
  }
  return out;
}

// Called by the scheduler. Returns how many reels were counted.
export async function countVotes({ now = new Date() } = {}) {
  if (!process.env.INSTAGRAM_ACCESS_TOKEN) { console.warn("[SpareEarthVotes] no Instagram token, votes not counted"); return 0; }
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  const { data: rows, error } = await supabase.from(TABLE).select("id,n,media_id")
    .eq("platform", "instagram").eq("status", "posted").not("media_id", "is", null).gte("posted_at", since);
  if (error) throw new Error(`vote read failed: ${error.message}`);

  let done = 0;
  for (const row of rows ?? []) {
    try {
      const comments = await readComments(row.media_id);
      const { a, b } = tallyVotes(comments);
      const { error: uErr } = await supabase.from(TABLE)
        .update({ votes_a: a, votes_b: b, comments_count: comments.length, votes_at: now.toISOString() })
        .eq("id", row.id);
      if (uErr) throw new Error(uErr.message);
      done++;
    } catch (err) {
      console.warn(`[SpareEarthVotes] #${row.n} not counted: ${err.message}`);
    }
  }
  if (done) console.log(`[SpareEarthVotes] counted votes on ${done} reel(s)`);
  return done;
}
