import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readTrackInfo } from "../server/tags.ts";
import {
  ArtworkFinder, checkCoverJpeg, cleanAlbum, isAllowedImageHost, matchConfidence, nameSimilarity,
} from "../server/artwork.ts";
import { chunked, fakeJpeg, flac, m4a, mp3, mp3v24, startFakeServices, type FakeServices } from "./fixtures.ts";

const MBID = "0b836ed2-8203-42e5-ad21-b1565bd34746";

// ------------------------------------------------------------------ tags

test("reads ID3v2.3 tags, MusicBrainz IDs and embedded art", async () => {
  const info = await readTrackInfo(chunked(mp3({
    artist: "Paul McCartney & Wings", albumArtist: "Paul McCartney", album: "All the Best!", mbReleaseId: MBID,
    picture: fakeJpeg(),
  })), "01.mp3");
  assert.deepEqual(info, {
    artist: "Paul McCartney & Wings", albumArtist: "Paul McCartney", album: "All the Best!", mbReleaseId: MBID, embeddedArt: true,
  });
  const none = await readTrackInfo(chunked(mp3({ artist: "Sigrid", album: "Don't Kill My Vibe" })), "a.mp3");
  assert.equal(none.embeddedArt, false);
  assert.equal(none.album, "Don't Kill My Vibe");
});

test("reads ID3v2.4 UTF-8 tags", async () => {
  const info = await readTrackInfo(chunked(mp3v24({ artist: "Sigur Rós", album: "Ágætis byrjun", picture: fakeJpeg() })), "a.mp3");
  assert.deepEqual(info, { artist: "Sigur Rós", album: "Ágætis byrjun", embeddedArt: true });
});

test("MP3 without a tag has no art; unknown formats are unknown", async () => {
  assert.deepEqual(await readTrackInfo(chunked(Buffer.alloc(5000, 0xfb)), "a.mp3"), { embeddedArt: false });
  assert.deepEqual(await readTrackInfo(chunked(Buffer.from("RIFF....WAVEfmt ")), "a.wav"), { embeddedArt: null });
});

test("reads FLAC Vorbis comments and pictures", async () => {
  const info = await readTrackInfo(chunked(flac({ artist: "Queen", album: "Innuendo", mbReleaseGroupId: MBID.toUpperCase() })), "a.flac");
  assert.deepEqual(info, { artist: "Queen", album: "Innuendo", mbReleaseGroupId: MBID, embeddedArt: false });
  const withPic = await readTrackInfo(chunked(flac({ album: "X", picture: fakeJpeg() })), "a.flac");
  assert.equal(withPic.embeddedArt, true);
});

test("reads M4A tags, and gives up politely when moov is past the cap", async () => {
  const info = await readTrackInfo(chunked(m4a({ artist: "Wings", albumArtist: "Paul McCartney", album: "Band on the Run", mbReleaseId: MBID, picture: fakeJpeg() })), "a.m4a");
  assert.deepEqual(info, { artist: "Wings", albumArtist: "Paul McCartney", album: "Band on the Run", mbReleaseId: MBID, embeddedArt: true });
  const late = m4a({ album: "Late" }, false, 50_000);
  assert.equal((await readTrackInfo(chunked(late), "a.m4a")).album, "Late");
  assert.deepEqual(await readTrackInfo(chunked(late), "a.m4a", 20_000), { embeddedArt: null });
});

test("a cover frame cut off by the cap still counts as embedded art", async () => {
  const big = mp3({ album: "Big", picture: Buffer.alloc(200_000, 7) });
  const info = await readTrackInfo(chunked(big), "a.mp3", 50_000);
  assert.equal(info.embeddedArt, true);
  assert.equal(info.album, "Big");
});

// ------------------------------------------------------------------ names

test("cleanAlbum drops disc markers but keeps real titles", () => {
  assert.equal(cleanAlbum("Greatest Hits Vol. 1 [Disc 1]"), "Greatest Hits Vol. 1");
  assert.equal(cleanAlbum("Greatest Hits, Vol. 2 (1978-1985) [Disc 2]"), "Greatest Hits, Vol. 2 (1978-1985)");
  assert.equal(cleanAlbum("The Best Imitation Of Myself - Disc 2 - Live"), "The Best Imitation Of Myself");
  assert.equal(cleanAlbum("The Cars Anthology - Just What I Needed - Disc 2"), "The Cars Anthology - Just What I Needed");
  assert.equal(cleanAlbum("Rocky Horror Picture Show- 25th Anniversary Disc 1"), "Rocky Horror Picture Show- 25th Anniversary");
  assert.equal(cleanAlbum("Live EP"), "Live EP");
  assert.equal(cleanAlbum("Discovery"), "Discovery");
});

test("name matching ignores punctuation, case, accents and editions", () => {
  assert.equal(nameSimilarity("Don t Kill My Vibe - EP", "Don't Kill My Vibe - EP"), 1);
  assert.equal(nameSimilarity("Innuendo", "Innuendo (2011 Remaster)"), 1);
  assert.equal(nameSimilarity("Ágætis byrjun", "Agaetis Byrjun"), 1);
  assert.ok(nameSimilarity("Innuendo", "A Night at the Opera") < 0.3);
  assert.ok(matchConfidence({ artist: "Paul McCartney", album: "All The Best" }, "Paul McCartney", "All the Best!") >= 0.95);
  assert.ok(matchConfidence({ artist: "Paul McCartney", album: "All The Best" }, "Paul McCartney & Wings", "All the Best!") >= 0.9);
  assert.ok(matchConfidence({ artist: "Paul McCartney", album: "All The Best" }, "Ringo Starr", "Ringo") < 0.4);
  // A live album isn't the studio album, even though the names are close.
  assert.ok(matchConfidence({ artist: "Paper Lanterns", album: "Night Market (Live)" }, "Paper Lanterns", "Night Market") < 0.8);
  assert.ok(matchConfidence({ artist: "Paper Lanterns", album: "Night Market" }, "Paper Lanterns", "Night Market (Live)") < 0.8);
  assert.ok(matchConfidence({ artist: "Paper Lanterns", album: "Night Market (Live)" }, "Paper Lanterns", "Night Market Live in Osaka") >= 0.8);
  assert.ok(matchConfidence({ artist: "Queen", album: "Innuendo" }, "Queen", "Innuendo (Deluxe Edition)") >= 0.95);
});

test("matching rules from a real library", () => {
  const sure = (q: [string, string], r: [string, string]) => matchConfidence({ artist: q[0], album: q[1] }, r[0], r[1]) >= 0.85;
  // Different volumes are different albums.
  assert.ok(!sure(["Billy Joel", "Greatest Hits Vol. 1"], ["Billy Joel", "Greatest Hits, Volume III"]));
  assert.ok(!sure(["Various Artists", "Now That's What I Call Music! Vol. 5"], ["Various Artists", "Now That’s What I Call Music"]));
  assert.ok(sure(["Various Artists", "Rock Of The 80's, Vol. 1"], ["Various Artists", "Rock of the 80's, Volume 1"]));
  assert.ok(sure(["Billy Joel", "Greatest Hits, Vol. 2 (1978-1985)"], ["Billy Joel", "Greatest Hits, Vol. 2 (1978–1985)"]));
  // "Various Artists" alone proves nothing.
  assert.ok(matchConfidence({ artist: "Various Artists", album: "Pretty Woman (OST)" }, "Various Artists", "Spider-Man: Into the Spider-Verse") < 0.45);
  assert.ok(matchConfidence({ artist: "Various Artists", album: "Rocky Horror Show: The Ultimate & Best of" }, "Various Artists", "Various Artists") < 0.5);
  // A distinctive word missing on one side means "check this".
  assert.ok(!sure(["John Williams; Boston Pops Orchestra", "By Request - The Best Of John Williams & The Boston Pops Orchestra"],
    ["John Williams, Boston Pops Orchestra", "The Very Best of John Williams and the Boston Pops Orchestra"]));
  assert.ok(!sure(["Various Artists", "The 80's - Rock+On"], ["Various Artists", "80’s Rock"]));
  assert.ok(sure(["Cars", "The Cars Anthology - Just What I Needed"], ["The Cars", "Just What I Needed: The Cars Anthology"]));
  assert.ok(sure(["Various Artists", "Now That's What I Call Music! Vol. 5"], ["Various Artists", "Now That’s What I Call Music 5"]));
  assert.ok(sure(["Lorrie Morgan", "Greatest Hits"], ["Lorrie Morgan", "Greatest Hits"]));
  // No artist to check: never certain.
  assert.ok(!sure(["", "Paprika"], ["Ruffin", "Paprika"]));
  assert.ok(sure(["Porcupine Tree", "Lazarus EP"], ["Porcupine Tree", "Lazarus"]));
  // Store notes don't get in the way.
  assert.equal(cleanAlbum("Black Rat [Explicit]"), "Black Rat");
  assert.equal(cleanAlbum("11411 [Amazon MP3 Exclusive]"), "11411");
  assert.equal(cleanAlbum("Inside (The Songs)"), "Inside (The Songs)");
});

test("checkCoverJpeg accepts baseline and refuses progressive or non-JPEG", () => {
  assert.deepEqual(checkCoverJpeg(fakeJpeg(500, 496)), { width: 500, height: 496 });
  assert.throws(() => checkCoverJpeg(fakeJpeg(500, 500, true)), /progressive/);
  assert.throws(() => checkCoverJpeg(Buffer.from("\x89PNG\r\n")), /JPEG/);
});

test("image hosts are an allowlist", () => {
  assert.ok(isAllowedImageHost("coverartarchive.org"));
  assert.ok(isAllowedImageHost("ia800505.us.archive.org"));
  assert.ok(isAllowedImageHost("is1-ssl.mzstatic.com"));
  assert.ok(!isAllowedImageHost("evilarchive.org"));
  assert.ok(!isAllowedImageHost("127.0.0.1"));
  assert.ok(!isAllowedImageHost("archive.org.evil.com"));
});

// ------------------------------------------------------------------ finder

let svc: FakeServices;
let finder: ArtworkFinder;

before(async () => {
  svc = await startFakeServices([
    { id: "rg1", artist: "Paul McCartney", title: "All the Best!", year: "1987", mb: true, itunes: true },
    { id: "rg2", artist: "Paul McCartney", title: "Pure McCartney", year: "2016", mb: true },
    { id: "rg3", artist: "Lissie", title: "Live EP", year: "2009", itunes: true },
  ]);
  finder = new ArtworkFinder({
    userAgent: "Q2Transfer-test/1.0 ( https://example.com )",
    endpoints: { musicbrainz: svc.url, coverArtArchive: svc.url, itunes: svc.url },
    extraImageHosts: ["127.0.0.1"],
    musicbrainzInterval: 0,
    itunesInterval: 0,
    backoffScale: 0,
  });
});
after(() => svc.close());

test("retries when MusicBrainz is busy", async () => {
  svc.busy(2);
  const r = await finder.find({ artist: "Paul McCartney", album: "All The Best" });
  assert.equal(r.candidates[0]?.album, "All the Best!");
  svc.busy(20);
  const failed = await finder.find({ artist: "Paul McCartney", album: "Pure McCartney" });
  assert.match(failed.warnings[0], /busy/);
  svc.busy(0);
});

test("finds a MusicBrainz cover and skips iTunes when it's confident", async () => {
  svc.requests.length = 0;
  const r = await finder.find({ artist: "Paul McCartney", album: "All The Best" });
  assert.equal(r.candidates[0].source, "musicbrainz");
  assert.equal(r.candidates[0].album, "All the Best!");
  assert.match(r.candidates[0].imageUrl, /\/caa\/rg1-500\.jpg$/);
  assert.ok(r.candidates[0].confidence >= 0.95);
  assert.ok(!svc.requests.some((x) => x.path.startsWith("/search")), "iTunes not asked");
  assert.ok(svc.requests.every((x) => x.userAgent?.startsWith("Q2Transfer-test/")), "every request names the app");
});

test("thorough search asks iTunes too; iTunes fills in when MusicBrainz has nothing", async () => {
  const both = await finder.find({ artist: "Paul McCartney", album: "All The Best" }, { thorough: true });
  assert.deepEqual([...new Set(both.candidates.map((c) => c.source))].sort(), ["itunes", "musicbrainz"]);
  const it = await finder.find({ artist: "Lissie", album: "Live EP" });
  assert.equal(it.candidates[0].source, "itunes");
  assert.match(it.candidates[0].imageUrl, /600x600bb\.jpg$/);
});

test("exact MusicBrainz IDs from tags come first", async () => {
  const r = await finder.find({ artist: "x", album: "y", mbReleaseGroupId: "rg2" });
  assert.equal(r.candidates[0].confidence, 1);
  assert.match(r.candidates[0].imageUrl, /rg2-500/);
});

test("no match gives an empty list, not an error", async () => {
  const r = await finder.find({ artist: "Nobody", album: "Zzyzx Qwerty" });
  assert.deepEqual(r, { candidates: [], warnings: [] });
});

test("fetchImage follows redirects within allowed hosts only", async () => {
  const img = await finder.fetchImage(`${svc.url}/caa/rg1-500.jpg`);
  assert.equal(img.type, "image/jpeg");
  assert.equal(img.data[0], 0xff);
  await assert.rejects(finder.fetchImage(`${svc.url}/escape`), /Cover Art Archive or iTunes/);
  await assert.rejects(finder.fetchImage(`${svc.url}/not-image`), /isn't an image/);
  await assert.rejects(new ArtworkFinder({ userAgent: "t" }).fetchImage(`${svc.url}/caa/rg1-500.jpg`), /Cover Art Archive or iTunes/);
  await assert.rejects(new ArtworkFinder({ userAgent: "t" }).fetchImage("http://coverartarchive.org/x.jpg"), /Cover Art Archive or iTunes/);
});
