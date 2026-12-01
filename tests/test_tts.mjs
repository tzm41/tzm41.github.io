import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { createTtsEngine } from "../shared/tts.js";
import { buildReaderText as lazyBuildReaderText, tts as lazyTts } from "../shared/tts-loader.js";

function createMockSpeechEnv() {
  const spoken = [];
  let cancelCount = 0;
  let resumeCount = 0;

  class MockUtterance {
    constructor(text) {
      this.text = text;
      this.lang = "";
      this.rate = 1;
      this.onend = null;
      this.onerror = null;
    }
  }

  const synth = {
    speaking: false,
    pending: false,
    paused: false,
    speak(utt) {
      this.speaking = true;
      spoken.push(utt);
    },
    cancel() {
      cancelCount += 1;
      const prev = spoken[spoken.length - 1];
      this.speaking = false;
      this.pending = false;
      this.paused = false;
      if (prev && typeof prev.onerror === "function") {
        prev.onerror({ error: "canceled" });
      }
    },
    resume() {
      resumeCount += 1;
      this.paused = false;
    },
  };

  return {
    synth,
    MockUtterance,
    spoken,
    getCancelCount: () => cancelCount,
    getResumeCount: () => resumeCount,
  };
}

describe("TTS Engine global session & cross-section handoff", () => {
  it("seamlessly switches between a Top News card and a Brief item (and back)", () => {
    const env = createMockSpeechEnv();
    const engine = createTtsEngine({
      synth: env.synth,
      UtteranceCtor: env.MockUtterance,
      storage: null,
      cancelDelayMs: 0,
    });

    const topCard = {
      id: "top_news:story-1",
      title: "Top Story One",
      text: "Top Story One. Summary sentence here.",
      sectionId: "top_news",
    };
    const briefItem = {
      id: "morning_brief:0",
      title: "Morning brief bullet",
      text: "Morning brief bullet about markets.",
      sectionId: "morning_brief",
    };

    // 1. Start playing Top News card
    assert.equal(engine.toggleItem(topCard), true);
    assert.equal(engine.getState().status, "playing");
    assert.equal(engine.getState().currentId, "top_news:story-1");
    assert.equal(engine.getState().autoAdvanced, false);
    assert.equal(env.spoken.length, 1);

    // 2. Tap Listen on Brief item while Top News card is playing
    assert.equal(engine.toggleItem(briefItem), true);
    assert.equal(engine.getState().status, "playing");
    assert.equal(engine.getState().currentId, "morning_brief:0");
    assert.equal(engine.getState().sectionId, null);
    assert.equal(env.getCancelCount(), 1);
    assert.equal(env.spoken.length, 2);
    assert.match(env.spoken[1].text, /Morning brief bullet/);

    // 3. Tap Listen on Top News card while Brief item is playing
    assert.equal(engine.toggleItem(topCard), true);
    assert.equal(engine.getState().status, "playing");
    assert.equal(engine.getState().currentId, "top_news:story-1");
    assert.equal(env.getCancelCount(), 2);
    assert.equal(env.spoken.length, 3);
    assert.match(env.spoken[2].text, /Top Story One/);

    // 4. Tap same Top News card again -> pauses, then resumes
    assert.equal(engine.toggleItem(topCard), true);
    assert.equal(engine.getState().status, "paused");
    assert.equal(engine.toggleItem(topCard), true);
    assert.equal(engine.getState().status, "playing");
  });

  it("defers speak() after cancel() when cancelDelayMs > 0 so async cancel cannot kill the new utterance", async () => {
    const env = createMockSpeechEnv();
    const engine = createTtsEngine({
      synth: env.synth,
      UtteranceCtor: env.MockUtterance,
      storage: null,
      cancelDelayMs: 25,
    });

    const topCard = { id: "top_news:s1", title: "Story 1", text: "Story one text.", sectionId: "top_news" };
    const briefItem = { id: "morning_brief:0", title: "Brief 0", text: "Brief zero text.", sectionId: "morning_brief" };

    // Initial start from idle is synchronous (honors iOS Safari user-gesture requirement)
    engine.toggleItem(topCard);
    assert.equal(env.spoken.length, 1);

    // Switching while playing cancels immediately and defers the new speak()
    engine.toggleItem(briefItem);
    assert.equal(engine.getState().status, "playing");
    assert.equal(engine.getState().currentId, "morning_brief:0");
    assert.equal(env.spoken.length, 1);

    await new Promise((r) => setTimeout(r, 45));
    assert.equal(env.spoken.length, 2);
    assert.match(env.spoken[1].text, /Brief zero text/);
  });

  it("retries once on unexpected interrupted/canceled error on active session and resets cleanly if retry fails", () => {
    const env = createMockSpeechEnv();
    const engine = createTtsEngine({
      synth: env.synth,
      UtteranceCtor: env.MockUtterance,
      storage: null,
      cancelDelayMs: 0,
    });

    engine.toggleItem({ id: "morning_brief:0", title: "Brief 0", text: "Brief zero text." });
    assert.equal(env.spoken.length, 1);

    // Simulate browser race killing the newly started utterance
    env.spoken[0].onerror({ error: "interrupted" });
    assert.equal(engine.getState().status, "playing");
    assert.equal(env.spoken.length, 2);

    // If the retry is also canceled, engine resets cleanly to idle instead of freezing
    env.spoken[1].onerror({ error: "canceled" });
    assert.equal(engine.getState().status, "idle");
    assert.equal(engine.getState().currentId, null);
  });

  it("shares session cleanly between section queues and individual items, setting autoAdvanced only on queue advance", () => {
    const env = createMockSpeechEnv();
    const engine = createTtsEngine({
      synth: env.synth,
      UtteranceCtor: env.MockUtterance,
      storage: null,
      cancelDelayMs: 0,
    });

    const briefQueue = [
      { id: "morning_brief:0", title: "Brief 0", text: "First brief.", sectionId: "morning_brief" },
      { id: "morning_brief:1", title: "Brief 1", text: "Second brief.", sectionId: "morning_brief" },
    ];
    const topCard = { id: "top_news:s1", title: "Top 1", text: "Top story.", sectionId: "top_news" };

    engine.toggleSection("morning_brief", briefQueue);
    assert.equal(engine.getState().sectionId, "morning_brief");
    assert.equal(engine.getState().queueLength, 2);
    assert.equal(engine.getState().autoAdvanced, false);

    // Finish first item -> auto-advances to second item
    env.spoken[env.spoken.length - 1].onend();
    assert.equal(engine.getState().currentId, "morning_brief:1");
    assert.equal(engine.getState().autoAdvanced, true);

    // Tap a Top News card -> replaces section queue cleanly
    engine.toggleItem(topCard);
    assert.equal(engine.getState().sectionId, null);
    assert.equal(engine.getState().currentId, "top_news:s1");
    assert.equal(engine.getState().queueLength, 1);
    assert.equal(engine.getState().autoAdvanced, false);
  });
});

describe("TTS lazy loader facade parity", () => {
  it("exposes matching idle state schema before tts.js loads", () => {
    const snap = lazyTts.getState();
    assert.equal(snap.status, "idle");
    assert.equal(snap.currentId, null);
    assert.equal(snap.currentItem, null);
    assert.equal(snap.sectionId, null);
    assert.equal(snap.queueLength, 0);
  });

  it("extracts titles for brief bullet objects and plain strings before tts.js loads", () => {
    const bulletObj = lazyBuildReaderText(
      { text: "**Markets** rallied on Monday.", category: "Economy" },
      { kind: "bullet", bulletStyle: "regular" }
    );
    assert.equal(bulletObj.title, "Markets rallied on Monday.");
    assert.ok(bulletObj.text);

    const legacyStr = lazyBuildReaderText("Legacy brief bullet text.", { kind: "bullet" });
    assert.equal(legacyStr.title, "Legacy brief bullet text.");
    assert.ok(legacyStr.text);
  });
});
