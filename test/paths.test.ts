import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROOT, ancestry, asFolder, baseName, isSupportedType, isWithin, join, normalize, parentOf, validateName,
} from "../server/paths.ts";

test("normalize keeps paths inside the card and collapses slashes", () => {
  assert.equal(normalize("/mnt/mmc"), ROOT);
  assert.equal(normalize("/mnt/mmc/"), ROOT);
  assert.equal(normalize("/mnt/mmc//Queen///Innuendo/"), "/mnt/mmc/Queen/Innuendo");
  assert.throws(() => normalize("/mnt/"));
  assert.throws(() => normalize("/etc/passwd"));
  assert.throws(() => normalize("/mnt/mmc/../../etc"));
  assert.throws(() => normalize("relative/path"));
  assert.throws(() => normalize("/mnt/mmcx/a"));
});

test("folder/file helpers", () => {
  assert.equal(asFolder("/mnt/mmc/a"), "/mnt/mmc/a/");
  assert.equal(parentOf("/mnt/mmc/a/b.mp3"), "/mnt/mmc/a/");
  assert.equal(parentOf("/mnt/mmc/a/"), "/mnt/mmc/");
  assert.equal(baseName("/mnt/mmc/a/b c.mp3"), "b c.mp3");
  assert.equal(join("/mnt/mmc/a/", "b", "c.mp3"), "/mnt/mmc/a/b/c.mp3");
  assert.deepEqual(ancestry("/mnt/mmc/a/b"), ["/mnt/mmc/a/", "/mnt/mmc/a/b/"]);
  assert.ok(isWithin("/mnt/mmc/A/b", "/mnt/mmc/a"));
  assert.ok(!isWithin("/mnt/mmc/ab", "/mnt/mmc/a"));
});

test("file types", () => {
  assert.ok(isSupportedType("song.FLAC"));
  assert.ok(isSupportedType("cover.jpeg"));
  assert.ok(!isSupportedType("notes.txt"));
  assert.ok(!isSupportedType("README"));
  assert.ok(!isSupportedType(".flac"));
});

test("validateName", () => {
  assert.equal(validateName("  Hello  "), "Hello");
  for (const bad of ["", "  ", "a/b", "a:b", 'a"b', "a?", "..", "trailing."]) {
    assert.throws(() => validateName(bad), bad);
  }
  assert.equal(validateName("Björk – Jóga 日本 (A+B 100%)"), "Björk – Jóga 日本 (A+B 100%)");
});
