// node --test test/*.test.js
// The vote count decides which way the next episode goes, so reading one comment
// and adding them up are both tested on their own (pure, no network, no database).
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.SUPABASE_URL ??= "http://localhost";
process.env.SUPABASE_SECRET_KEY ??= "test";
const { voteOf, tallyVotes } = await import("../modules/spare-earth-votes.js");

test("a bare letter is a vote", () => {
  for (const t of ["A", "a", " a ", "A!", "A.", "(A)", "A 🔥", "🔥 A", "a!!!"]) assert.equal(voteOf(t), "a", t);
  for (const t of ["B", "b", "B!!", "b.", "(b)", "B 😭"]) assert.equal(voteOf(t), "b", t);
});

test("a letter with a reason is a vote", () => {
  assert.equal(voteOf("A because he is just a kid"), "a");
  assert.equal(voteOf("A for sure"), "a");
  assert.equal(voteOf("a all day"), "a");
  assert.equal(voteOf("B, the ranger said stay out"), "b");
  assert.equal(voteOf("b no question"), "b");
});

test("naming the choice is a vote, wherever it sits", () => {
  assert.equal(voteOf("Option A"), "a");
  assert.equal(voteOf("definitely option b"), "b");
  assert.equal(voteOf("team B"), "b");
  assert.equal(voteOf("I vote A"), "a");
  assert.equal(voteOf("I'd go with B"), "b");
  assert.equal(voteOf("my answer is A"), "a");
});

test("ordinary comments are not votes", () => {
  for (const t of ["a great video", "A masterpiece", "amazing", "ab", "abc", "be careful", "bro what",
    "maybe", "this is a banger", "", null, undefined, "A's a good grade", "b4 the flood"]) {
    assert.equal(voteOf(t), null, String(t));
  }
});

test("votes add up, one per person, last one wins", () => {
  assert.deepEqual(tallyVotes([]), { a: 0, b: 0, voters: 0 });
  assert.deepEqual(tallyVotes(null), { a: 0, b: 0, voters: 0 });
  const comments = [
    { username: "kim", text: "A" },
    { username: "kim", text: "wait no, B" },          // not a vote: does not start with or name a choice
    { username: "lee", text: "B" },
    { username: "lee", text: "option A" },            // lee changed their mind
    { username: "sam", text: "nice video" },
    { username: "pat", text: "b!!" },
    { text: "A" },                                    // no name: still counts
  ];
  assert.deepEqual(tallyVotes(comments), { a: 3, b: 1, voters: 4 });
});
