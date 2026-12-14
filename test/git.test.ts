import { test } from "node:test";
import assert from "node:assert/strict";
import { findOnPath } from "../src/git.ts";

test("git_safety: on Windows git resolves through PATH only, first match wins", () => {
  const files = new Set(["C:\\tools\\git\\cmd\\git.exe", "D:\\other\\git.exe"]);
  const isFile = (p: string) => files.has(p);
  assert.equal(findOnPath("git", "C:\\Windows;C:\\tools\\git\\cmd;D:\\other", isFile), "C:\\tools\\git\\cmd\\git.exe");
  assert.equal(findOnPath("git", "C:\\Windows;;C:\\nothing", isFile), undefined);
  // an empty or relative entry would mean the workspace: skip it
  assert.equal(findOnPath("git", ".;;D:\\other", (p) => p === "git.exe" || p === ".\\git.exe" || files.has(p)), "D:\\other\\git.exe");
});

test("git_safety: quoted PATH entries are unquoted before the lookup", () => {
  const isFile = (p: string) => p === "C:\\Program Files\\Git\\cmd\\git.exe";
  assert.equal(findOnPath("git", '"C:\\Program Files\\Git\\cmd";C:\\Windows', isFile), "C:\\Program Files\\Git\\cmd\\git.exe");
});
