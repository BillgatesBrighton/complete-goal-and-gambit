"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");
const downloadRoot = path.join(projectRoot, "frontend", "downloads");

test("legacy Android Player App is absent while the Companion download remains", () => {
    for (const relativePath of [
        "android-trial/app/build.gradle.kts",
        "android-trial/app/src/main/AndroidManifest.xml",
        "android-trial/download/goal-gambit-trial.apk"
    ]) {
        assert.equal(fs.existsSync(path.join(projectRoot, relativePath)), false, relativePath + " is removed");
    }

    const downloads = fs.readdirSync(downloadRoot);
    assert.deepEqual(downloads.filter((name) => /goal-gambit-player/i.test(name)), []);
    assert.equal(fs.existsSync(path.join(downloadRoot, "goal-gambit-companion.apk")), true);

    for (const relativePath of [
        "frontend/pages/index.html",
        "frontend/pages/match-hub.html",
        "frontend/pages/notification-settings.html",
        "frontend/js/api.js"
    ]) {
        const source = fs.readFileSync(path.join(projectRoot, relativePath), "utf8");
        assert.doesNotMatch(source, /goal-gambit-player|Player App/i, relativePath + " has no Player App promotion");
    }
});
