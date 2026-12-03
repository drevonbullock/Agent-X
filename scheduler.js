import cron from "node-cron";
import { runThreads, runLinkedIn, runVideo } from "./index.js";
import { checkPerf, processVariationQueue } from "./modules/variation-engine.js";
import { runWeeklyAnalysis } from "./modules/feedback-loop.js";
import { processYouTubeVideo } from "./modules/youtube-cutter.js";
import { analyzeHookPerformance } from "./modules/hook-tester.js";
import { pollThreadsReplies, pollLinkedInComments } from "./modules/comment-reply.js";
import { runAnalyticsCycle } from "./analytics/index.js";
import { processReviewQueue } from "./modules/review-queue.js";
import { mineCompetitors, loadDynamicThemes } from "./modules/competitor-research.js";
import { checkRepeatEngagers } from "./modules/lead-capture.js";
import { runWeeklyBatch, publishNextApproved } from "./modules/wicks-wisdom.js";
import { runWeeklyReels } from "./modules/wick-reel-batch.js";
import { pollTelegramApprovals, deliverPendingPosts, deliverPendingReels } from "./modules/wick-telegram.js";
import { syncWickMetrics } from "./modules/wick-analytics.js";
import { initTokens, refreshTokens, checkAnthropicCredit, checkLinkedInToken, checkTelegram } from "./modules/token-manager.js";
import { isHiggsfieldCliAvailable } from "./agent/generate-higgsfield.js";
import { checkRls } from "./modules/rls-guard.js";
import { ensureHiggsfieldAuth, keepAlive } from "./modules/higgsfield-auth.js";
import { runDoctor } from "./modules/wick-doctor.js";
import { publishDueReels } from "./modules/spare-earth-queue.js";
import { sendPendingReviews, sendPendingNotices } from "./modules/spare-earth-review.js";
import { countVotes } from "./modules/spare-earth-votes.js";
import supabase from "./supabase/client.js";

export function startScheduler() {

  const paused = () => process.env.POSTING_PAUSED === "true";
  // Wick's Wisdom is RETIRED (replaced by Spare Earth). Its crons stay in the
  // code but only run with WICK_ENABLED=true, so unpausing Agent X can never
  // post Wick money content on the Spare Earth account.
  const wickOn = () => process.env.WICK_ENABLED === "true";

  // Load competitor-derived design themes into the variant pool at startup.
  loadDynamicThemes().catch((err) => console.warn(`[Scheduler] loadDynamicThemes failed: ${err.message}`));

  // Validate + load Meta tokens (Supabase-stored beats env seed). Logs loudly if dead.
  initTokens().catch((err) => console.warn(`[Scheduler] initTokens failed: ${err.message}`));

  // Anthropic key health — a dead/out-of-credits key kills ALL platforms at once.
  checkAnthropicCredit().catch((err) => console.warn(`[Scheduler] Anthropic health check failed: ${err.message}`));
  checkTelegram().catch((err) => console.warn(`[Scheduler] Telegram health check failed: ${err.message}`));

  // Every public table must have RLS on. A table created without it is readable
  // AND writable by anyone holding the anon key, which is public by design. This
  // is checked at boot and daily because the last such hole was found by a
  // vendor email weeks later, not by us.
  checkRls().catch((err) => console.warn(`[Scheduler] RLS guard failed: ${err.message}`));

  // Hydrate the Higgsfield credentials file from Supabase. Railway containers
  // start with no ~/.config/higgsfield, which is why every weekly batch used to
  // no-op there. Without this the batches cannot generate art.
  ensureHiggsfieldAuth().catch((err) => console.warn(`[Scheduler] Higgsfield auth failed: ${err.message}`));

  // LinkedIn token health — expires ~60 days, can't auto-refresh; dead = text-only posts.
  checkLinkedInToken().catch((err) => console.warn(`[Scheduler] LinkedIn health check failed: ${err.message}`));

  // ── TOKEN REFRESH — every 3 days at 3:15am: keep IG/Threads tokens alive ──
  cron.schedule("15 3 */3 * *", async () => {
    try { await refreshTokens(); }
    catch (err) { console.error(`[Scheduler] Token refresh failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── LINKEDIN — 1x/day at the golden hour (engagement-optimized 2026-07-29) ──
  // ONE high-effort conversation-starter post concentrates all engagement + the
  // author's own replies into a single window. Frequent posting fragments reach
  // and LinkedIn suppresses flooders, so 7x/day was working against engagement.
  // News cards moved off LinkedIn (still on IG/Threads).
  cron.schedule("30 9 * * *", async () => {
    if (paused()) { console.log(`[Scheduler] PAUSED — LinkedIn skipped`); return; }
    console.log(`[${new Date().toISOString()}] LinkedIn: 9:30 AM (conversation starter)`);
    try { await runLinkedIn(false); }
    catch (err) { console.error(`[Scheduler] LinkedIn failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── LINKEDIN COMMENT AUTO-REPLY — every 20 min (author replies = #1 signal) ──
  cron.schedule("*/20 * * * *", async () => {
    if (paused()) return;
    try { await pollLinkedInComments(); }
    catch (err) { console.error(`[Scheduler] LinkedIn replies failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── INSTAGRAM — Agent X no longer posts to Instagram (2026-07-30). ────────
  // The account was repurposed to WICK'S WISDOM, a separate faceless brand with
  // its own batch pipeline (modules/wicks-wisdom.js) + human approval gate.
  // Same IG account and token; different content system entirely.

  // ── SPARE EARTH — What-If reels, 10am and 5pm ET ─────────────────────────
  // The IG account is @thespareearth now. Finished reels wait in Supabase
  // scheduled_reels with a publish_at; this posts at most one due reel per tick.
  // Its own kill switch (SPARE_EARTH_PAUSED), NOT POSTING_PAUSED.
  cron.schedule("*/10 * * * *", async () => {
    try { await publishDueReels(); }
    catch (err) { console.error(`[Scheduler] Spare Earth queue failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── SPARE EARTH REVIEW — send finished cuts to Telegram for Approve / Pull ─
  // A new reel arrives as status pending_review. Nothing posts until Dre taps
  // Approve, which gives it the next open 10am / 5pm slot. Taps are picked up
  // by the Telegram poll below.
  cron.schedule("*/2 * * * *", async () => {
    try { await sendPendingReviews(); }
    catch (err) { console.error(`[Scheduler] Spare Earth review send failed: ${err.message}`); }
    try { await sendPendingNotices(); }
    catch (err) { console.error(`[Scheduler] Spare Earth notice send failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── SPARE EARTH VOTES — count A / B comments on posted series episodes ────
  // Read-only on Instagram. Saves the count on the reel's row, where the build
  // that writes the next episode reads it.
  cron.schedule("7,37 * * * *", async () => {
    try { await countVotes(); }
    catch (err) { console.error(`[Scheduler] Spare Earth vote count failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── WICK'S WISDOM (retired) — 2 posts/day at 9am and 12pm ET ─────────────
  // Each slot publishes the oldest APPROVED post whose format differs from the
  // last one published, so the feed alternates styles instead of running four
  // VERSUS carousels back to back.
  const wickPublish = (label) => async () => {
    if (!wickOn() || paused()) return;
    console.log(`[${new Date().toISOString()}] Wick: ${label}`);
    try { await publishNextApproved(); }
    catch (err) { console.error(`[Scheduler] Wick ${label} failed: ${err.message}`); }
  };
  cron.schedule("0 9 * * *",  wickPublish("9:00am"),  { timezone: "America/New_York" });
  cron.schedule("0 12 * * *", wickPublish("12:00pm"), { timezone: "America/New_York" });

  // ── WICK TRENDS — refresh the algorithm + money-culture brief Sunday 4:30am ──
  // Dre, 2026-09-15: "know what the algorithm is pushing and what the current
  // culture on money is and always follow those." Runs before the 6am batch so
  // each week is written against a fresh brief. A failure keeps the last brief.
  cron.schedule("30 4 * * 0", async () => {
    try {
      if (!wickOn()) return;
      const { refreshTrendBrief } = await import("./modules/wick-trends.js");
      await refreshTrendBrief();
    } catch (err) { console.error(`[Scheduler] Wick trend refresh failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── WICK'S WISDOM — build next weekly batch Sunday 6am (QUEUED, never posted) ──
  cron.schedule("0 6 * * 0", async () => {
    if (!wickOn() || paused()) return;
    try { await runWeeklyBatch(); }
    catch (err) { console.error(`[Scheduler] Wick batch failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── WICK DELIVERY SWEEP — every 5 min, catch anything never delivered ────
  // The batch pushes each post as it is built, but a transient Telegram failure
  // (or the batch being killed mid-run) leaves a finished post invisible. This
  // retries anything with no telegram_sent_at. NOT gated on paused(): pausing
  // publishing should not stop Dre seeing what was built.
  cron.schedule("*/5 * * * *", async () => {
    if (!wickOn()) return;
    try {
      await deliverPendingPosts();
      await deliverPendingReels();
    } catch (err) { console.error(`[Scheduler] Wick delivery sweep failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── WICK IMAGE QA — daily 7am, before the queue watchdog and publish slot ─
  // Dre, 2026-08-09: "always run an analysis where you can see where the image
  // is high quality and good" + "no ai slop". A vision audit that day found 6 of
  // 9 queued posts unpublishable (bodies cut off, a slice of toast with human
  // hands, Wick absent entirely). None of it was detectable without looking.
  // Auto-pulls anything BAD and teaches the image prompts from the failure.
  cron.schedule("0 7 * * *", async () => {
    if (!wickOn()) return;
    try {
      const { auditQueue } = await import("./modules/wick-image-qa.js");
      await auditQueue({ autoPull: true });
    } catch (err) { console.error(`[Scheduler] Wick image QA failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── WICK QUEUE WATCHDOG — daily 8am, before the 9am publish slot ─────────
  // Dre had to come and ask why nothing posted. The weekly batch had skipped
  // silently for two Sundays and the queue drained to zero unnoticed. This
  // warns while there is still runway, and shouts once there is none.
  // NOT gated on paused(): knowing the queue is empty matters most when
  // publishing is off, since nothing else would reveal it.
  cron.schedule("0 8 * * *", async () => {
    // runDoctor supersedes the bare queue check. The queue going empty was a
    // SYMPTOM: the cause was a dead Higgsfield login, and the old check never
    // looked at auth, so it reported "queue empty, build a batch on your Mac"
    // every day for a week while the real answer was "re-run auth login".
    if (!wickOn()) return;
    try { await runDoctor(); }
    catch (err) { console.error(`[Scheduler] Wick doctor failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── HIGGSFIELD KEEPALIVE — 2am and 8pm ──────────────────────────────────
  // The access token lives ~24 HOURS and used to be refreshed in exactly one
  // place: scheduler boot. A container that did not restart for a day lost it,
  // and once the refresh_token lapsed too the credential was permanently dead.
  // That is precisely how 2026-08-14 to 08-21 happened.
  //
  // Two runs a day means the longest gap is 18h, comfortably inside the 24h
  // life, so the refresh chain can never lapse again. Both hours are chosen to
  // miss every batch (reels 5am, carousels 6am) and both publish slots (9am,
  // 12pm): refreshing ROTATES the token and would kill an in-flight batch.
  // NOT gated on paused(): a paused system still needs a living credential.
  cron.schedule("0 2,20 * * *", async () => {
    try {
      const r = await keepAlive();
      if (!r.ok) console.error(`[Scheduler] Higgsfield keepalive FAILED: ${r.reason}`);
    } catch (err) { console.error(`[Scheduler] Higgsfield keepalive threw: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── WICK REELS — 14 a week, built Sunday 5am ────────────────────────────
  // Reels draw only from the two 10% lanes, so this runs before the carousel
  // batch claims the week's topics out of the same registry.
  cron.schedule("0 5 * * 0", async () => {
    if (!wickOn() || paused()) return;
    console.log(`[${new Date().toISOString()}] Wick: weekly reel batch`);
    try { await runWeeklyReels(); }
    catch (err) { console.error(`[Scheduler] Wick reel batch failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── WICK APPROVALS — poll Telegram for taps and commands ────────────────
  // Every 30s, not every 2 minutes. A Telegram callback query expires after
  // about a minute, so a 2 minute poll answered every tap too late: the button
  // never changed and a slash command sat unanswered long enough to look broken.
  // node-cron has second granularity when the expression has six fields.
  cron.schedule("*/30 * * * * *", async () => {
    try { await pollTelegramApprovals(); }
    catch (err) { console.error(`[Scheduler] Wick Telegram poll failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── VIDEO — 1x/day at 9pm: one render, fanned out to all platforms (held for review) ──
  cron.schedule("0 21 * * *", async () => {
    if (paused()) { console.log(`[Scheduler] PAUSED — daily video skipped`); return; }
    // Dre rejected the card-style Hyperframes look (2026-07-18). Videos only
    // render via the scene-based paper-cut pipeline, which needs the
    // authenticated higgsfield CLI. Set VIDEO_ALLOW_FALLBACK=true to override.
    if (!isHiggsfieldCliAvailable() && process.env.VIDEO_ALLOW_FALLBACK !== "true") {
      console.log(`[Scheduler] Video skipped — higgsfield CLI not authenticated on this host (paper-cut pipeline required).`);
      return;
    }
    console.log(`[${new Date().toISOString()}] Video: 9:00 PM (all platforms, held for review)`);
    try { await runVideo(); }
    catch (err) { console.error(`[Scheduler] Daily video failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── THREADS — 7x/day, all text ──────────────────────────────────────────
  // News images were removed on 2026-08-01: Dre reported they were not
  // performing while the casual text starters were gaining engagement, so the
  // two news slots became text rather than being dropped. Threads rewards
  // frequency, so cutting to 5 would have handed back reach on top of removing
  // the format that was underperforming.
  const thText = (label) => async () => {
    if (paused()) { console.log(`[Scheduler] PAUSED — Threads ${label} skipped`); return; }
    console.log(`[${new Date().toISOString()}] Threads: ${label} (text)`);
    try { await runThreads(); }
    catch (err) { console.error(`[Scheduler] Threads ${label} failed: ${err.message}`); }
  };
  cron.schedule("30 8 * * *",  thText("8:30am"),   { timezone: "America/New_York" });
  cron.schedule("30 9 * * *",  thText("9:30am"),   { timezone: "America/New_York" });
  cron.schedule("30 11 * * *", thText("11:30am"),  { timezone: "America/New_York" });
  cron.schedule("30 13 * * *", thText("1:30pm"),   { timezone: "America/New_York" });
  cron.schedule("30 15 * * *", thText("3:30pm"),   { timezone: "America/New_York" });
  cron.schedule("30 17 * * *", thText("5:30pm"),   { timezone: "America/New_York" });
  cron.schedule("30 20 * * *", thText("8:30pm"),   { timezone: "America/New_York" });

  // ── VARIATION QUEUE — every 30 minutes (crash-safe, survives restarts) ───
  cron.schedule("*/30 * * * *", async () => {
    if (paused()) { return; }
    try { await processVariationQueue(); }
    catch (err) { console.error(`[Scheduler] VariationQueue failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── COMMENT REPLIES — Threads every 15 minutes ────────────────────────────
  cron.schedule("*/15 * * * *", async () => {
    if (paused()) { return; }
    try { await pollThreadsReplies(); }
    catch (err) { console.error(`[Scheduler] ThreadsReplies failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── VIDEO REVIEW QUEUE — publish approved videos every 10 minutes ─────────
  cron.schedule("*/10 * * * *", async () => {
    if (paused()) { return; }
    try { await processReviewQueue(); }
    catch (err) { console.error(`[Scheduler] ReviewQueue failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── VARIATION ENGINE — every 6 hours ─────────────────────────────────────
  cron.schedule("0 */6 * * *", async () => {
    if (paused()) { return; }
    try { await checkPerf(); }
    catch (err) { console.error(`[Scheduler] VariationEngine failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── FEEDBACK LOOP — every 3 days at midnight ─────────────────────────────
  cron.schedule("0 0 */3 * *", async () => {
    if (paused()) { return; }
    try { await runWeeklyAnalysis(); }
    catch (err) { console.error(`[Scheduler] FeedbackLoop failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── COMPETITOR MINING — every Sunday 1am: analyze rivals, refresh dynamic themes ──
  cron.schedule("0 1 * * 0", async () => {
    if (paused()) { return; }
    try { await mineCompetitors(); }
    catch (err) { console.error(`[Scheduler] CompetitorMining failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── YOUTUBE CUTTER — daily at 11am (offset from LinkedIn 9am + IG 10am) ──
  cron.schedule("0 11 * * *", async () => {
    if (paused()) { return; }
    const channelId = process.env.YOUTUBE_CHANNEL_ID;
    if (!channelId) return;

    try {
      const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
      const res = await fetch(rssUrl);
      if (!res.ok) throw new Error(`RSS fetch failed (${res.status})`);
      const xml = await res.text();
      const match = xml.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
      if (!match) { console.log(`[YouTubeCutter] No video in RSS`); return; }

      const videoId = match[1];
      const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
      const { data: seen } = await supabase.from("news_seen").select("id").eq("article_url", videoUrl).maybeSingle();
      if (seen) { console.log(`[YouTubeCutter] Already processed: ${videoUrl}`); return; }

      console.log(`[YouTubeCutter] New video: ${videoUrl}`);
      await processYouTubeVideo(videoUrl);
      await supabase.from("news_seen").insert({ article_url: videoUrl, headline: `YouTube: ${videoId}`, posted: true });
    } catch (err) {
      console.error(`[Scheduler] YouTubeCutter failed: ${err.message}`);
    }
  }, { timezone: "America/New_York" });

  // ── RLS GUARD — daily 4am: catch any table created without RLS ──────────────
  // NOT gated on paused(): a kill switch on posting must never disable a
  // security check. Auto-protects and alerts the ops channel.
  cron.schedule("0 4 * * *", async () => {
    try { await checkRls(); }
    catch (err) { console.error(`[Scheduler] RLS guard failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── LEAD CAPTURE — every hour: detect repeat engagers → Telegram + GHL ──────
  cron.schedule("0 * * * *", async () => {
    if (paused()) { return; }
    try { await checkRepeatEngagers(); }
    catch (err) { console.error(`[Scheduler] LeadCapture failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── ANALYTICS — every 6 hours (offset :45): pull real metrics, learn, decide A/B ──
  cron.schedule("45 */6 * * *", async () => {
    if (paused()) { return; }
    try { await runAnalyticsCycle(); }
    catch (err) { console.error(`[Scheduler] Analytics failed: ${err.message}`); }
    // Wick lives in wick_posts, which runAnalyticsCycle never touches, so its
    // shares/saves would stay at zero. The brand optimises for shares, so this
    // is the one metric that has to be real.
    if (wickOn()) try { await syncWickMetrics(); }
    catch (err) { console.error(`[Scheduler] Wick metrics sync failed: ${err.message}`); }
  }, { timezone: "America/New_York" });

  // ── HOOK TESTER — every 6 hours (offset :30) ─────────────────────────────
  cron.schedule("30 */6 * * *", async () => {
    if (paused()) { return; }
    try {
      const result = await analyzeHookPerformance();
      const count = result.total_analyzed ?? 0;
      const topCount = result.top_hooks?.length ?? 0;
      console.log(`[HookTester] Analyzed ${count} posts — ${topCount} top hooks`);
    } catch (err) {
      console.error(`[Scheduler] HookTester failed: ${err.message}`);
    }
  }, { timezone: "America/New_York" });

  console.log("Scheduler active — all times EST:");
  console.log(`  BRAND_PLATFORMS: ${process.env.BRAND_PLATFORMS ?? "(not set — defaulting to linkedin only)"}`);
  console.log("  LinkedIn  : 1x/day — 9:30am conversation starter + seed comment + 20-min auto-reply");
  console.log(`  Instagram : Spare Earth — queued What-If reels, 10:00am + 5:00pm (${process.env.SPARE_EARTH_PAUSED === "true" ? "PAUSED" : "on"})`);
  console.log(`  Wick      : retired (${wickOn() ? "WICK_ENABLED=true, crons ON" : "crons off"})`);
  console.log("  Threads   : 7x/day — all text");
  console.log("  Video     : 9:00pm daily — one render, all platforms, held for review");
  console.log("  Leads     : every hour (repeat engager detection → Telegram + GHL)");
  console.log("  Var queue : every 30 minutes (crash-safe job queue)");
  console.log("  Variation : every 6 hours");
  console.log("  Replies   : every 15 minutes (Threads polling)");
  console.log("  Review    : every 10 minutes (publish approved videos)");
  console.log("  Feedback  : every 3 days at midnight");
  console.log("  Competitor: Sundays 1:00am (IG Business Discovery + Claude vision → dynamic themes)");
  console.log("  YouTube   : 11:00am daily (if YOUTUBE_CHANNEL_ID set)");
  console.log("  HookTester: every 6 hours (:30 offset)");
  console.log("  Analytics : every 6 hours (:45 offset) — metric sync + learn + A/B decide");
}
