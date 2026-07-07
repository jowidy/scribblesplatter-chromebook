const SETTINGS_KEY = "scribblesplatter.pwa.settings";
const HISTORY_KEY = "scribblesplatter.pwa.history";
const HUMAN_PACE_CEILING_WPM = 260;

const colors = {
  statsText: "#faf4e8",
  statsMuted: "#c5bba9",
  grid: "#4b463e",
  pace: "#58c5be",
  word: "#f44d55",
  profile: "#74ca82",
  cream: "#fffaf0",
  danger: "#be2c2d",
  armed: "#e8202d",
  free: "#48925c"
};

const $ = (id) => document.getElementById(id);

const els = {
  setupScreen: $("setup-screen"),
  editorScreen: $("editor-screen"),
  historyScreen: $("history-screen"),
  setupForm: $("setup-form"),
  wordGoal: $("word-goal"),
  sessionHours: $("session-hours"),
  sessionMinutes: $("session-minutes"),
  pressure: $("pressure"),
  viewStats: $("view-stats"),
  wordsReadout: $("words-readout"),
  timeReadout: $("time-readout"),
  paceReadout: $("pace-readout"),
  wordProgress: $("word-progress"),
  pressureLight: $("pressure-light"),
  draft: $("draft"),
  statsPane: $("stats-pane"),
  copyDraft: $("copy-draft"),
  saveDraft: $("save-draft"),
  finishSession: $("finish-session"),
  newSession: $("new-session"),
  sessionChart: $("session-chart"),
  historyChart: $("history-chart"),
  sessionStats: $("session-stats"),
  historicalStats: $("historical-stats"),
  recordSummary: $("record-summary"),
  historyBack: $("history-back"),
  clearHistory: $("clear-history"),
  homeHistoryChart: $("home-history-chart"),
  homeHistoricalStats: $("home-historical-stats"),
  homeRecordSummary: $("home-record-summary"),
  toast: $("toast")
};

let history = loadHistory();
let settings = loadSettings();
let session = null;
let editingFromPunishment = false;
let toastTimer = 0;

hydrateSettings();
wireEvents();
registerServiceWorker();
showScreen("setup");

function wireEvents() {
  els.setupForm.addEventListener("submit", (event) => {
    event.preventDefault();
    startSession();
  });

  els.viewStats.addEventListener("click", showHistoryScreen);
  els.historyBack.addEventListener("click", () => showScreen("setup"));
  els.clearHistory.addEventListener("click", clearHistoryWithConfirmation);
  els.copyDraft.addEventListener("click", copyDraft);
  els.saveDraft.addEventListener("click", saveDraft);
  els.finishSession.addEventListener("click", () => {
    if (session?.active || session?.freeWrite) {
      finishSession("manual");
    }
  });
  els.newSession.addEventListener("click", () => showScreen("setup"));

  els.draft.addEventListener("input", () => {
    if (!session) {
      return;
    }

    if (!editingFromPunishment) {
      session.lastInputAt = Date.now();
      stopPunishment();
    }

    if (session.freeWrite) {
      updateFreeWriteReadout();
      return;
    }

    updateSession();
  });

  window.addEventListener("resize", () => {
    if (session?.finalizedStats) {
      renderSessionCharts();
    }
    renderHistoryChart(els.homeHistoryChart, history);
  });
}

function hydrateSettings() {
  els.wordGoal.value = settings.wordGoal;
  els.sessionHours.value = Math.floor(settings.sessionMinutes / 60);
  els.sessionMinutes.value = settings.sessionMinutes % 60;
  els.pressure.value = String(settings.pressureSeconds);
  const stakes = document.querySelector(`input[name="stakes"][value="${settings.stakes}"]`);
  if (stakes) {
    stakes.checked = true;
  }
}

function startSession() {
  const wordGoal = clampInt(els.wordGoal.value, 1, 50000, 500);
  const durationMinutes = Math.max(
    1,
    clampInt(els.sessionHours.value, 0, 24, 0) * 60 + clampInt(els.sessionMinutes.value, 0, 59, 20)
  );
  const graceSeconds = clampInt(els.pressure.value, 3, 60, 8);
  const stakes = document.querySelector("input[name='stakes']:checked")?.value ?? "Splatter";

  settings = { wordGoal, sessionMinutes: durationMinutes, pressureSeconds: graceSeconds, stakes };
  saveSettings(settings);

  const now = Date.now();
  session = {
    wordGoal,
    durationMinutes,
    graceSeconds,
    stakes,
    startedAt: now,
    endsAt: now + durationMinutes * 60 * 1000,
    lastInputAt: now,
    lastSampleAt: now,
    nextSampleAt: now + 5000,
    lastSampleWords: 0,
    samples: [{ elapsedSeconds: 0, wordCount: 0, intervalWpm: 0, cumulativeWpm: 0 }],
    active: true,
    freeWrite: false,
    recorded: false,
    finalizedSamples: null,
    finalizedText: "",
    finalizedStats: null,
    timerId: window.setInterval(updateSession, 250),
    deleteTimerId: 0
  };

  els.draft.value = "";
  els.draft.readOnly = false;
  els.statsPane.classList.remove("is-visible");
  els.newSession.disabled = true;
  els.finishSession.disabled = false;
  setPressureIndicator(0, false);
  updateSession();
  showScreen("editor");
  requestAnimationFrame(() => els.draft.focus());
}

function finishSession(reason) {
  if (!session || (!session.active && !session.freeWrite)) {
    return;
  }

  session.active = false;
  session.freeWrite = false;
  window.clearInterval(session.timerId);
  stopPunishment();
  els.draft.readOnly = true;
  els.finishSession.disabled = true;
  els.newSession.disabled = false;
  finalizeTimedSession(Date.now());
  recordCurrentSession();
  showStats();
  showToast(reason === "goal" ? "Goal reached." : "Session finished.");
}

function enterFreeWrite(reason) {
  if (!session?.active) {
    return;
  }

  session.active = false;
  session.freeWrite = true;
  window.clearInterval(session.timerId);
  stopPunishment();
  els.draft.readOnly = false;
  els.finishSession.disabled = false;
  els.newSession.disabled = false;
  finalizeTimedSession(Date.now());
  recordCurrentSession();
  showStats();
  setPressureFree();
  updateFreeWriteReadout();
  showToast(reason === "goal" ? "Goal reached. Free Write is on." : "Time is up. Free Write is on.");
}

function updateSession() {
  if (!session?.active) {
    return;
  }

  const now = Date.now();
  const words = countWords(els.draft.value);
  const elapsedSeconds = Math.max(0.1, (now - session.startedAt) / 1000);
  const remainingSeconds = Math.max(0, (session.endsAt - now) / 1000);
  const pace = words / (elapsedSeconds / 60);

  captureSamples(now, words);
  renderSessionReadout(words, remainingSeconds, pace);

  if (words >= session.wordGoal) {
    captureFinalSample(now, words);
    enterFreeWrite("goal");
    return;
  }

  if (remainingSeconds <= 0) {
    captureFinalSample(now, words);
    enterFreeWrite("time");
    return;
  }

  const idleSeconds = (now - session.lastInputAt) / 1000;
  const quietSeconds = Math.min(2, session.graceSeconds * 0.35);
  const fadeSeconds = Math.max(0.25, session.graceSeconds - quietSeconds);
  const pressure = clamp((idleSeconds - quietSeconds) / fadeSeconds, 0, 1);
  const armed = session.stakes === "Splatter" && idleSeconds >= Math.max(0, session.graceSeconds - 1);
  setPressureIndicator(pressure, armed);

  if (idleSeconds >= session.graceSeconds) {
    startPunishment();
  }
}

function updateFreeWriteReadout() {
  if (!session) {
    return;
  }

  const words = countWords(els.draft.value);
  els.wordsReadout.textContent = `${words}/${session.wordGoal}`;
  els.timeReadout.textContent = "Free";
  els.paceReadout.textContent = "Free write";
  els.wordProgress.style.width = `${Math.min(100, Math.round(words * 100 / Math.max(1, session.wordGoal)))}%`;
}

function renderSessionReadout(words, remainingSeconds, pace) {
  els.wordsReadout.textContent = `${words}/${session.wordGoal}`;
  els.timeReadout.textContent = formatClock(remainingSeconds);
  els.paceReadout.textContent = `${Math.round(pace)} WPM`;
  els.wordProgress.style.width = `${Math.min(100, Math.round(words * 100 / Math.max(1, session.wordGoal)))}%`;
}

function captureSamples(now, words) {
  if (!session || now < session.nextSampleAt) {
    return;
  }

  captureFinalSample(now, words);
  session.nextSampleAt = now + 5000;
}

function captureFinalSample(now, words) {
  if (!session) {
    return;
  }

  const elapsedSeconds = Math.max(0.1, (now - session.startedAt) / 1000);
  const intervalSeconds = Math.max(0.1, (now - session.lastSampleAt) / 1000);
  const intervalWords = Math.max(0, words - session.lastSampleWords);
  const intervalWpm = intervalWords / (intervalSeconds / 60);
  const cumulativeWpm = words / (elapsedSeconds / 60);
  const last = session.samples[session.samples.length - 1];

  if (last && Math.abs(last.elapsedSeconds - elapsedSeconds) < 0.25 && last.wordCount === words) {
    return;
  }

  session.samples.push({ elapsedSeconds, wordCount: words, intervalWpm, cumulativeWpm });
  session.lastSampleAt = now;
  session.lastSampleWords = words;
}

function finalizeTimedSession(now) {
  if (!session || session.finalizedStats) {
    return;
  }

  const timedText = els.draft.value;
  const timedWords = countWords(timedText);
  captureFinalSample(now, timedWords);
  session.finalizedSamples = session.samples.map((sample) => ({ ...sample }));
  session.finalizedText = timedText;
  session.finalizedStats = analyzeSession(session.finalizedSamples, timedText, timedWords >= session.wordGoal);
}

function recordCurrentSession() {
  if (!session || session.recorded || session.samples.length === 0) {
    return;
  }

  const stats = session.finalizedStats ?? analyzeSession(session.samples, els.draft.value, countWords(els.draft.value) >= session.wordGoal);
  history.unshift({
    endedAt: new Date().toISOString(),
    wordGoal: session.wordGoal,
    durationMinutes: session.durationMinutes,
    pressureSeconds: session.graceSeconds,
    stakes: session.stakes,
    words: stats.words,
    elapsedSeconds: stats.elapsedSeconds,
    averageWpm: stats.averageWpm,
    peakWpm: stats.peakWpm,
    averageWordLength: stats.averageWordLength,
    averageSentenceLength: stats.averageSentenceLength,
    sentenceCv: stats.sentenceCv,
    sentenceSwing: stats.sentenceSwing,
    averageParagraphLength: stats.averageParagraphLength,
    longestParagraph: stats.longestParagraph,
    paragraphCv: stats.paragraphCv,
    gradeLevel: stats.gradeLevel,
    longestQuiet: stats.longestQuiet,
    proseProfile: stats.proseProfile,
    paceRankLabel: stats.paceRankLabel,
    goalReached: stats.goalReached
  });

  history = history.slice(0, 50);
  session.recorded = true;
  saveHistory(history);
}

function startPunishment() {
  if (!session || session.stakes !== "Splatter") {
    return;
  }

  if (!els.draft.value.trim()) {
    stopPunishment();
    return;
  }

  if (!session.deleteTimerId) {
    session.deleteTimerId = window.setInterval(deleteLastWord, 1000);
  }
}

function stopPunishment() {
  if (session?.deleteTimerId) {
    window.clearInterval(session.deleteTimerId);
    session.deleteTimerId = 0;
  }

  if (session?.active) {
    setPressureIndicator(0, false);
  }
}

function deleteLastWord() {
  if (!session || !els.draft.value.trim()) {
    stopPunishment();
    return;
  }

  editingFromPunishment = true;
  const caret = els.draft.selectionStart;
  els.draft.value = els.draft.value.replace(/\s*\S+\s*$/, "");
  els.draft.selectionStart = els.draft.selectionEnd = Math.min(els.draft.value.length, caret);
  editingFromPunishment = false;
  updateSession();
}

function setPressureIndicator(pressure, armed) {
  pressure = pressure < 0.1 ? 0 : Math.round(clamp(pressure, 0, 1) * 32) / 32;
  els.pressureLight.style.background = armed
    ? colors.armed
    : blend(colors.cream, colors.danger, pressure);
}

function setPressureFree() {
  els.pressureLight.style.background = colors.free;
}

function showStats() {
  const samples = session?.finalizedSamples ?? session?.samples ?? [{ elapsedSeconds: 0, wordCount: 0, intervalWpm: 0, cumulativeWpm: 0 }];
  const text = session?.finalizedText || els.draft.value;
  els.statsPane.classList.add("is-visible");
  renderStatsSummary(samples, text);
}

function renderStatsSummary(samples, text) {
  const stats = session?.finalizedStats ?? analyzeSession(samples, text, countWords(text) >= (session?.wordGoal ?? settings.wordGoal));
  const paceRank = paceRankFor(stats.averageWpm);

  renderSessionChart(els.sessionChart, samples);
  renderHistoryChart(els.historyChart, history);
  els.sessionStats.innerHTML = statRows([
    ["Words", String(stats.words)],
    ["Average pace", `${fmt(stats.averageWpm, 1)} wpm`],
    ["Pace rank", paceRank.label, paceRank.color],
    ["Peak pace", `${fmt(stats.peakWpm, 1)} wpm`],
    ["Average word length", `${fmt(stats.averageWordLength, 1)} letters`],
    ["Average sentence length", `${fmt(stats.averageSentenceLength, 1)} words`],
    ["ARI reading level", `Grade ${fmt(stats.gradeLevel, 1)}`],
    ["Prose profile", stats.proseProfile, colors.profile],
    ["Sentence variability", `${sentenceVariabilityLabel(stats.sentenceCv)} (${fmt(stats.sentenceCv, 2)} CV)`],
    ["Sentence swing", `${fmt(stats.sentenceSwing, 1)} words`],
    ["Paragraph mass", `${paragraphMassLabel(stats.averageParagraphLength)} (${fmt(stats.averageParagraphLength, 1)} words avg)`],
    ["Longest paragraph", `${stats.longestParagraph} words`],
    ["Paragraph variability", `${paragraphVariabilityLabel(stats.paragraphCv)} (${fmt(stats.paragraphCv, 2)} CV)`],
    ["Longest quiet stretch", `${fmt(stats.longestQuiet, 0)}s`]
  ]);

  renderHistoricalStats(els.historicalStats);
  renderRecords(els.recordSummary, history, false);
}

function showHistoryScreen() {
  showScreen("history");
  renderHistoryChart(els.homeHistoryChart, history);
  renderHistoricalStats(els.homeHistoricalStats);
  renderRecords(els.homeRecordSummary, history, true);
}

function renderHistoricalStats(target) {
  if (history.length === 0) {
    target.innerHTML = statRows([["Tracked sessions", "0"]]);
    return;
  }

  const averagePace = avg(history.map((entry) => entry.averageWpm));
  const totalWords = sum(history.map((entry) => entry.words));
  const totalElapsed = sum(history.map((entry) => entry.elapsedSeconds));
  const averageWords = avg(history.map((entry) => entry.words));
  const averageElapsed = avg(history.map((entry) => entry.elapsedSeconds));
  const successRate = history.filter(sessionGoalReached).length * 100 / history.length;
  const averageWordLength = avg(history.map((entry) => entry.averageWordLength));
  const averageSentenceLength = avg(history.map((entry) => entry.averageSentenceLength));
  const validPeaks = history.map((entry) => entry.peakWpm).filter(isHumanPace);
  const rank = paceRankFor(averagePace);
  const profile = `${wordLengthTexture(averageWordLength)} and ${sentenceLengthTexture(averageSentenceLength)}`;

  target.innerHTML = statRows([
    ["Tracked sessions", String(history.length)],
    ["Total Words", `${totalWords} words`],
    ["Total Writing Time", formatDuration(totalElapsed)],
    ["Average words per session", fmt(averageWords, 0)],
    ["Average time per session", formatDuration(averageElapsed)],
    ["Session success rate", `${fmt(successRate, 1)}%`],
    ["Overarching pace rank", rank.label, rank.color],
    ["Biggest Session", `${Math.max(...history.map((entry) => entry.words))} words`],
    ["Average pace", `${fmt(averagePace, 1)} wpm`],
    ["Peak pace", validPeaks.length ? `${fmt(Math.max(...validPeaks), 1)} wpm` : "No clean peak yet"],
    ["Average word length", `${fmt(averageWordLength, 1)} letters`],
    ["Average sentence length", `${fmt(averageSentenceLength, 1)} words`],
    ["ARI reading level", `Grade ${fmt(avg(history.map((entry) => entry.gradeLevel)), 1)}`],
    ["Sentence variability", `${fmt(avg(history.map((entry) => entry.sentenceCv)), 2)} CV`],
    ["Sentence swing", `${fmt(avg(history.map((entry) => entry.sentenceSwing)), 1)} words`],
    ["Paragraph mass", `${fmt(avg(history.map((entry) => entry.averageParagraphLength)), 1)} words avg`],
    ["Longest paragraph", `${Math.max(...history.map((entry) => entry.longestParagraph))} words`],
    ["Paragraph variability", `${fmt(avg(history.map((entry) => entry.paragraphCv)), 2)} CV`],
    ["Overarching Prose Profile", profile, colors.profile]
  ]);
}

function renderRecords(target, records, editable) {
  target.innerHTML = "";

  if (records.length === 0) {
    target.textContent = "No saved sessions yet.";
    return;
  }

  records.forEach((entry) => {
    const row = document.createElement("div");
    row.className = "record-row";
    const text = document.createElement("span");
    text.textContent = formatRecord(entry);
    row.append(text);

    if (editable) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "delete-record";
      button.textContent = "X";
      button.addEventListener("click", () => deleteHistoryRecord(entry));
      row.append(button);
    }

    target.append(row);
  });
}

function clearHistoryWithConfirmation() {
  if (history.length === 0) {
    showToast("No saved history to clear.");
    return;
  }

  if (!window.confirm("Clear all saved writing session history? This cannot be undone.")) {
    return;
  }

  history = [];
  saveHistory(history);
  showHistoryScreen();
}

function deleteHistoryRecord(entry) {
  if (!window.confirm(`Delete this saved session?\n\n${formatRecord(entry)}`)) {
    return;
  }

  history = history.filter((candidate) => candidate.endedAt !== entry.endedAt);
  saveHistory(history);
  showHistoryScreen();
}

function analyzeSession(samples, text, goalReached) {
  const words = countWords(text);
  const elapsedSeconds = Math.max(1, samples.at(-1)?.elapsedSeconds ?? 1);
  const averageWpm = words / (elapsedSeconds / 60);
  const humanPaces = samples.map((sample) => sample.intervalWpm).filter(isHumanPace);
  const peakWpm = humanPaces.length ? Math.max(...humanPaces) : 0;
  const averageWordLength = getAverageWordLength(text);
  const sentenceLengths = getSentenceLengths(text);
  const averageSentenceLength = sentenceLengths.length ? avg(sentenceLengths) : 0;
  const sentenceCv = coefficientOfVariation(sentenceLengths);
  const sentenceSwingValue = sentenceSwing(sentenceLengths);
  const paragraphs = getParagraphWordCounts(text);
  const averageParagraphLength = paragraphs.length ? avg(paragraphs) : 0;
  const longestParagraph = paragraphs.length ? Math.max(...paragraphs) : 0;
  const paragraphCv = coefficientOfVariation(paragraphs);
  const gradeLevel = automatedReadabilityIndex(averageWordLength, averageSentenceLength);
  const longestQuiet = longestQuietStretch(samples);
  const proseProfile = `${wordLengthTexture(averageWordLength)} and ${sentenceLengthTexture(averageSentenceLength)}`;
  const rank = paceRankFor(averageWpm);

  return {
    words,
    elapsedSeconds,
    averageWpm,
    peakWpm,
    averageWordLength,
    averageSentenceLength,
    sentenceCv,
    sentenceSwing: sentenceSwingValue,
    averageParagraphLength,
    longestParagraph,
    paragraphCv,
    gradeLevel,
    longestQuiet,
    proseProfile,
    paceRankLabel: rank.label,
    goalReached
  };
}

function renderSessionChart(canvas, samples) {
  const chartSamples = samples.length > 1 ? samples : [
    { elapsedSeconds: 0, wordCount: 0, intervalWpm: 0 },
    { elapsedSeconds: 1, wordCount: 0, intervalWpm: 0 }
  ];
  const maxElapsed = Math.max(1, ...chartSamples.map((sample) => sample.elapsedSeconds));
  const smoothed = smoothWpmSamples(chartSamples, smoothingWindowFor(chartSamples, maxElapsed));
  drawDualLineChart(canvas, {
    leftLabel: "WPM (smoothed)",
    rightLabel: "Wordcount",
    xLabels: (ratio) => formatElapsed(maxElapsed * ratio),
    leftValues: smoothed.map((point) => ({ x: point.elapsedSeconds / maxElapsed, y: point.wpm })),
    rightValues: chartSamples.map((sample) => ({ x: sample.elapsedSeconds / maxElapsed, y: sample.wordCount })),
    maxLeft: niceCeiling(Math.max(10, ...smoothed.map((point) => point.wpm))),
    maxRight: niceCeiling(Math.max(1, ...chartSamples.map((sample) => sample.wordCount)))
  });
}

function renderHistoryChart(canvas, records) {
  const ordered = [...records].sort((a, b) => new Date(a.endedAt) - new Date(b.endedAt)).slice(-50);
  if (ordered.length < 2) {
    drawEmptyChart(canvas, "History appears after two sessions.");
    return;
  }

  drawDualLineChart(canvas, {
    leftLabel: "Average WPM",
    rightLabel: "Wordcount",
    xLabels: (ratio) => {
      const index = Math.round(ratio * (ordered.length - 1));
      return String(index + 1);
    },
    leftValues: ordered.map((entry, index) => ({ x: ordered.length === 1 ? 0 : index / (ordered.length - 1), y: entry.averageWpm })),
    rightValues: ordered.map((entry, index) => ({ x: ordered.length === 1 ? 0 : index / (ordered.length - 1), y: entry.words })),
    maxLeft: niceCeiling(Math.max(10, ...ordered.map((entry) => entry.averageWpm))),
    maxRight: niceCeiling(Math.max(1, ...ordered.map((entry) => entry.words)))
  });
}

function drawDualLineChart(canvas, config) {
  const ctx = prepareCanvas(canvas);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const plot = { left: 62, top: 48, width: Math.max(10, width - 126), height: Math.max(10, height - 102) };
  plot.right = plot.left + plot.width;
  plot.bottom = plot.top + plot.height;

  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = colors.statsMuted;
  ctx.lineWidth = 1;
  ctx.strokeRect(plot.left, plot.top, plot.width, plot.height);

  ctx.font = "12px Segoe UI, sans-serif";
  ctx.textBaseline = "middle";

  for (let i = 0; i <= 4; i++) {
    const ratio = i / 4;
    const y = plot.bottom - ratio * plot.height;
    ctx.strokeStyle = colors.grid;
    line(ctx, plot.left, y, plot.right, y);
    ctx.fillStyle = colors.statsText;
    ctx.textAlign = "right";
    ctx.fillText(fmt(config.maxLeft * ratio, 0), plot.left - 10, y);
    ctx.textAlign = "left";
    ctx.fillText(fmt(config.maxRight * ratio, 0), plot.right + 10, y);
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let i = 0; i <= 4; i++) {
    const ratio = i / 4;
    const x = plot.left + ratio * plot.width;
    ctx.strokeStyle = colors.statsMuted;
    line(ctx, x, plot.bottom, x, plot.bottom + 4);
    ctx.fillStyle = colors.statsText;
    ctx.fillText(config.xLabels(ratio), x, plot.bottom + 10);
  }

  drawSeries(ctx, config.leftValues, plot, config.maxLeft, colors.pace);
  drawSeries(ctx, config.rightValues, plot, config.maxRight, colors.word);

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = colors.pace;
  line(ctx, plot.left + 10, 20, plot.left + 32, 20, colors.pace, 2.5);
  ctx.fillText(config.leftLabel, plot.left + 40, 20);
  ctx.fillStyle = colors.word;
  line(ctx, plot.left + 170, 20, plot.left + 192, 20, colors.word, 2.5);
  ctx.fillText(config.rightLabel, plot.left + 200, 20);
}

function drawEmptyChart(canvas, message) {
  const ctx = prepareCanvas(canvas);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = colors.statsMuted;
  ctx.strokeRect(62, 48, Math.max(10, width - 126), Math.max(10, height - 102));
  ctx.fillStyle = colors.statsText;
  ctx.font = "12px Segoe UI, sans-serif";
  ctx.fillText(message, 76, 76);
}

function prepareCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(rect.width * scale));
  canvas.height = Math.max(1, Math.floor(rect.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  return ctx;
}

function drawSeries(ctx, values, plot, maxY, color) {
  if (values.length < 2) {
    return;
  }

  ctx.beginPath();
  values.forEach((point, index) => {
    const x = plot.left + clamp(point.x, 0, 1) * plot.width;
    const y = plot.bottom - (point.y / Math.max(1, maxY)) * plot.height;
    if (index === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

function line(ctx, x1, y1, x2, y2, color = null, width = 1) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  if (color) {
    ctx.strokeStyle = color;
  }
  ctx.lineWidth = width;
  ctx.stroke();
}

function smoothWpmSamples(samples, windowSize) {
  return samples.map((sample, index) => {
    const start = Math.max(0, index - windowSize + 1);
    const values = samples.slice(start, index + 1).map((item) => item.intervalWpm).filter(isHumanPace);
    return { elapsedSeconds: sample.elapsedSeconds, wpm: values.length ? avg(values) : 0 };
  });
}

function smoothingWindowFor(samples, maxElapsed) {
  if (samples.length <= 3) {
    return 1;
  }

  const sampleSpacing = Math.max(1, maxElapsed / Math.max(1, samples.length - 1));
  const windowSeconds = maxElapsed <= 300 ? 20 : maxElapsed <= 900 ? 45 : maxElapsed <= 1800 ? 75 : maxElapsed <= 3600 ? 120 : 180;
  return Math.min(samples.length, Math.max(3, Math.round(windowSeconds / sampleSpacing)));
}

function statRows(rows) {
  return rows.map(([label, value, color]) => {
    const style = color ? ` style="color: ${escapeHtml(color)}"` : "";
    const className = color ? "stat-value is-colored" : "stat-value";
    return `<div class="stat-row"><strong>${escapeHtml(label)}:</strong> <span class="${className}"${style}>${escapeHtml(value)}</span></div>`;
  }).join("");
}

function copyDraft() {
  navigator.clipboard?.writeText(els.draft.value).then(
    () => showToast("Draft copied."),
    () => showToast("Copy failed.")
  );
}

async function saveDraft() {
  const text = els.draft.value;
  const fileName = `scribblesplatter-${new Date().toISOString().slice(0, 10)}.txt`;

  if (await saveDraftToNativeDocuments(fileName, text)) {
    return;
  }

  downloadDraftFile(fileName, text);
  showToast(`Download started: ${fileName}`);
}

async function saveDraftToNativeDocuments(fileName, text) {
  const capacitor = window.Capacitor;
  const filesystem = capacitor?.Plugins?.Filesystem;
  const isNative = capacitor?.isNativePlatform?.() || capacitor?.getPlatform?.() === "android";

  if (!filesystem || !isNative) {
    return false;
  }

  const folder = "ScribbleSplatter";
  const path = `${folder}/${fileName}`;

  try {
    await filesystem.mkdir({
      path: folder,
      directory: "DOCUMENTS",
      recursive: true
    }).catch(() => {});

    await filesystem.writeFile({
      path,
      data: text,
      directory: "DOCUMENTS",
      encoding: "utf8",
      recursive: true
    });

    showToast(`Saved to Documents/${path}`);
    return true;
  } catch (error) {
    console.warn("Android save failed", error);
    showToast("Android save failed; trying download.");
    return false;
  }
}

function downloadDraftFile(fileName, text) {
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function showScreen(name) {
  for (const screen of [els.setupScreen, els.editorScreen, els.historyScreen]) {
    screen.classList.remove("is-active");
  }

  if (name === "editor") {
    els.editorScreen.classList.add("is-active");
  } else if (name === "history") {
    els.historyScreen.classList.add("is-active");
  } else {
    els.setupScreen.classList.add("is-active");
  }
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.add("is-visible");
  toastTimer = window.setTimeout(() => els.toast.classList.remove("is-visible"), 2200);
}

function loadSettings() {
  return {
    wordGoal: 500,
    sessionMinutes: 20,
    pressureSeconds: 8,
    stakes: "Splatter",
    ...readJson(SETTINGS_KEY, {})
  };
}

function saveSettings(value) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(value));
}

function loadHistory() {
  return readJson(HISTORY_KEY, []);
}

function saveHistory(value) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(value));
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

function countWords(text) {
  return text.match(/\S+/g)?.length ?? 0;
}

function getAverageWordLength(text) {
  const words = text.match(/\S+/g) ?? [];
  if (words.length === 0) {
    return 0;
  }
  return avg(words.map((word) => [...word].filter((char) => /\p{L}/u.test(char)).length));
}

function getSentenceLengths(text) {
  return [...text.matchAll(/[^.!?]+(?:[.!?]+|$)/g)]
    .map((match) => countWords(match[0]))
    .filter((count) => count > 0);
}

function getParagraphWordCounts(text) {
  return text.trim().split(/\r?\n+/)
    .map((paragraph) => countWords(paragraph))
    .filter((count) => count > 0);
}

function coefficientOfVariation(values) {
  if (values.length === 0) {
    return 0;
  }
  const average = avg(values);
  return average <= 0 ? 0 : standardDeviation(values, average) / average;
}

function standardDeviation(values, average) {
  if (values.length < 2) {
    return 0;
  }
  return Math.sqrt(avg(values.map((value) => Math.pow(value - average, 2))));
}

function sentenceSwing(values) {
  if (values.length < 2) {
    return 0;
  }

  let total = 0;
  for (let i = 1; i < values.length; i++) {
    total += Math.abs(values[i] - values[i - 1]);
  }
  return total / (values.length - 1);
}

function longestQuietStretch(samples) {
  let longest = 0;
  let current = 0;
  for (let i = 1; i < samples.length; i++) {
    const delta = samples[i].elapsedSeconds - samples[i - 1].elapsedSeconds;
    if (samples[i].wordCount <= samples[i - 1].wordCount) {
      current += delta;
      longest = Math.max(longest, current);
    } else {
      current = 0;
    }
  }
  return longest;
}

function automatedReadabilityIndex(averageWordLength, averageSentenceLength) {
  return Math.max(0, 4.71 * averageWordLength + 0.5 * averageSentenceLength - 21.43);
}

function paceRankFor(wpm) {
  if (wpm < 3) return { label: "Stone Tablet Engraver", color: "#2c60a8" };
  if (wpm < 6) return { label: "Illuminated Manuscriptionist", color: "#2a7ab5" };
  if (wpm < 10) return { label: "Calligrapher", color: "#2793b9" };
  if (wpm < 15) return { label: "Cautious Diarist", color: "#23a09a" };
  if (wpm < 23) return { label: "Working Novelist", color: "#31a676" };
  if (wpm < 33) return { label: "Newsroom Typist", color: "#5fad54" };
  if (wpm < 46) return { label: "Journalist on a Deadline", color: "#92b040" };
  if (wpm < 61) return { label: "Court Reporter in Training", color: "#bfaa37" };
  if (wpm < 81) return { label: "Transcriptionist", color: "#d68f33" };
  if (wpm < 121) return { label: "Dictation Transcriptionist", color: "#e06e30" };
  if (wpm < 181) return { label: "Auctioneer Transcriptionist", color: "#db4e2f" };
  if (wpm < 261) return { label: "Stenographer", color: "#cd3133" };
  if (wpm < 501) return { label: "Superhuman", color: "#ae2246" };
  return { label: "Artificial Intelligence", color: "#891c57" };
}

function wordLengthTexture(value) {
  if (value <= 0) return "No words";
  if (value < 4.1) return "Blunt";
  if (value < 4.8) return "Plainspoken";
  if (value < 5.5) return "Literary";
  if (value < 6.3) return "Dense";
  return "Baroque";
}

function sentenceLengthTexture(value) {
  if (value <= 0) return "no sentences";
  if (value < 9) return "clipped";
  if (value < 15) return "brisk";
  if (value < 23) return "balanced";
  if (value < 33) return "winding";
  return "labyrinthine";
}

function sentenceVariabilityLabel(cv) {
  if (cv <= 0) return "Single sentence";
  if (cv <= 0.25) return "Metronomic";
  if (cv <= 0.45) return "Steady";
  if (cv <= 0.70) return "Varied";
  if (cv <= 1.00) return "Jagged";
  return "Volatile";
}

function paragraphMassLabel(value) {
  if (value <= 0) return "No paragraphs";
  if (value <= 25) return "Fragmentary";
  if (value <= 60) return "Airy";
  if (value <= 100) return "Balanced";
  if (value <= 160) return "Dense";
  return "Blocklike";
}

function paragraphVariabilityLabel(cv) {
  if (cv <= 0) return "Single paragraph";
  if (cv <= 0.25) return "Very uniform";
  if (cv <= 0.50) return "Steady";
  if (cv <= 0.85) return "Varied";
  if (cv <= 1.25) return "Jagged";
  return "Erratic";
}

function isHumanPace(wpm) {
  return Number.isFinite(wpm) && wpm >= 0 && wpm <= HUMAN_PACE_CEILING_WPM;
}

function sessionGoalReached(entry) {
  return entry.goalReached || (entry.wordGoal > 0 && entry.words >= entry.wordGoal);
}

function formatRecord(entry) {
  return `${formatDateTime(entry.endedAt)}: ${entry.words} words, ${fmt(entry.averageWpm, 1)} wpm, goal ${entry.wordGoal}`;
}

function formatDateTime(value) {
  return new Date(value).toLocaleString([], {
    month: "numeric",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function formatClock(seconds) {
  seconds = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function formatDuration(seconds) {
  seconds = Math.max(0, seconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = Math.floor(seconds % 60);
  return hours >= 1 ? `${hours}h ${minutes}m` : `${minutes}m ${rest}s`;
}

function formatElapsed(seconds) {
  seconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function niceCeiling(value) {
  if (value <= 0) {
    return 1;
  }
  const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
  const normalized = value / magnitude;
  const nice = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return nice * magnitude;
}

function avg(values) {
  const clean = values.filter((value) => Number.isFinite(value));
  return clean.length ? clean.reduce((sum, value) => sum + value, 0) / clean.length : 0;
}

function sum(values) {
  return values.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
}

function fmt(value, digits) {
  return Number.isFinite(value) ? value.toFixed(digits).replace(/\.0+$|(\.\d*[1-9])0+$/, "$1") : "0";
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? clamp(parsed, min, max) : fallback;
}

function blend(left, right, amount) {
  const a = clamp(amount, 0, 1);
  const l = parseHex(left);
  const r = parseHex(right);
  const out = l.map((value, index) => Math.round(value + (r[index] - value) * a));
  return `rgb(${out[0]}, ${out[1]}, ${out[2]})`;
}

function parseHex(value) {
  const hex = value.replace("#", "");
  return [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function renderSessionCharts() {
  if (!session?.finalizedSamples) {
    return;
  }
  renderSessionChart(els.sessionChart, session.finalizedSamples);
  renderHistoryChart(els.historyChart, history);
}
