const STORAGE_KEY = "pomodesko-state";
const SCHEDULE_KEY = "pomodesko-schedule";
const DEFAULTS_REVISION_KEY = "pomodesko-defaults-revision";
const DEFAULTS_REVISION = 2;
const TICK_MS = 250;
const AWAY_THRESHOLD_MS = 2 * 60 * 1000;
const RESET_CONFIRM_MS = 3000;
const MIN_BLOCK_MINUTES = 1;
const MAX_BLOCK_MINUTES = 180;
const PHASE_TYPES = ["raise", "lower", "focus", "break"];

const PHASE_COPY = {
  raise: {
    chipLabel: "Raise",
    kicker: "Standing focus",
    instruction: "Raise desk",
    notificationTitle: "Raise your desk",
    notificationBody(minutes) {
      return `Stand up. ${minutesLabel(minutes)} of focused work.`;
    },
  },
  lower: {
    chipLabel: "Lower",
    kicker: "Sitting focus",
    instruction: "Lower desk",
    notificationTitle: "Lower your desk",
    notificationBody(minutes) {
      return `Sit down. ${minutesLabel(minutes)} of focused work.`;
    },
  },
  focus: {
    chipLabel: "Focus",
    kicker: "Focus",
    instruction: "Focus",
    notificationTitle: "Focus",
    notificationBody(minutes) {
      return `${minutesLabel(minutes)} on the work.`;
    },
  },
  break: {
    chipLabel: "Break",
    kicker: "Break",
    instruction: "Break",
    notificationTitle: "Break",
    notificationBody(minutes) {
      return `${minutesLabel(minutes)}. Step away from the desk.`;
    },
  },
};

const notifyButton = document.querySelector("#notify-button");
const kicker = document.querySelector("#phase-kicker");
const instruction = document.querySelector("#instruction");
const timeDisplay = document.querySelector("#time-display");
const progressBar = document.querySelector("#progress");
const progressFill = document.querySelector("#progress-fill");
const startButton = document.querySelector("#start-button");
const skipButton = document.querySelector("#skip-button");
const resetButton = document.querySelector("#reset-button");
const resetMenuPanel = document.querySelector("#reset-menu-panel");
const resetStepButton = document.querySelector("#reset-step-button");
const resetCycleButton = document.querySelector("#reset-cycle-button");
const roundLabel = document.querySelector("#round-label");
const soundToggle = document.querySelector("#sound-toggle");
const upNext = document.querySelector("#up-next");
const cycleList = document.querySelector("#cycle-list");
const scheduleToggle = document.querySelector("#schedule-toggle");
const scheduleEditor = document.querySelector("#schedule-editor");
const scheduleRows = document.querySelector("#schedule-rows");
const addBlockButton = document.querySelector("#add-block");
const restoreScheduleButton = document.querySelector("#restore-schedule");
const autoStartInput = document.querySelector("#auto-start");
const notificationNote = document.querySelector("#notification-note");
const liveRegion = document.querySelector("#live-region");

let phases = buildPhases(defaultBlocks());
let state = freshState();
let audioContext = null;
let paintedPhaseIndex = -1;
let resetCycleIsArmed = false;
let resetConfirmTimeoutId = 0;
let resetMenuIsOpen = false;

function minutesLabel(minutes) {
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

function defaultBlocks() {
  return [
    { id: "focus-1", type: "focus", minutes: 25 },
    { id: "break-1", type: "break", minutes: 5 },
    { id: "focus-2", type: "focus", minutes: 25 },
    { id: "break-2", type: "break", minutes: 5 },
    { id: "raise-25", type: "raise", minutes: 25 },
    { id: "break-3", type: "break", minutes: 5 },
    { id: "focus-3", type: "focus", minutes: 25 },
    { id: "break-4", type: "break", minutes: 30 },
  ];
}

function legacyDefaultBlocks() {
  return [
    { id: "raise-15", type: "raise", minutes: 15 },
    { id: "lower-10", type: "lower", minutes: 10 },
    { id: "break-1", type: "break", minutes: 5 },
    { id: "focus-1", type: "focus", minutes: 25 },
    { id: "break-2", type: "break", minutes: 5 },
    { id: "focus-2", type: "focus", minutes: 25 },
    { id: "break-3", type: "break", minutes: 5 },
    { id: "focus-3", type: "focus", minutes: 25 },
    { id: "break-4", type: "break", minutes: 5 },
  ];
}

function blocksMatch(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((block, index) => {
    const other = right[index];
    return block.id === other.id && block.type === other.type && block.minutes === other.minutes;
  });
}

function readDefaultsRevision() {
  try {
    const raw = localStorage.getItem(DEFAULTS_REVISION_KEY);
    const parsed = Number(raw);
    return Number.isInteger(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeDefaultsRevision(revision) {
  try {
    localStorage.setItem(DEFAULTS_REVISION_KEY, String(revision));
  } catch {
    // Storage can be blocked.
  }
}

function createPhaseId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return `block-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function createPhase(id, type, minutes) {
  const copy = PHASE_COPY[type];
  return {
    id,
    type,
    minutes,
    chipLabel: copy.chipLabel,
    kicker: copy.kicker,
    instruction: copy.instruction,
    notificationTitle: copy.notificationTitle,
    notificationBody: copy.notificationBody(minutes),
  };
}

function buildPhases(blocks) {
  return blocks.map((block) => createPhase(block.id, block.type, block.minutes));
}

function phaseDurationMs(phase) {
  return phase.minutes * 60 * 1000;
}

function isDeskPhase(phase) {
  return phase.type === "raise" || phase.type === "lower";
}

function currentPhase() {
  return phases[state.phaseIndex];
}

function freshState() {
  return {
    phaseIndex: 0,
    phaseId: phases[0].id,
    round: 1,
    running: false,
    endsAt: null,
    remainingMs: phaseDurationMs(phases[0]),
    sound: true,
    autoStart: true,
  };
}

function normalizeBlock(block, seenIds) {
  if (!block || typeof block !== "object") return null;
  if (!PHASE_TYPES.includes(block.type)) return null;
  if (!Number.isInteger(block.minutes) || block.minutes < MIN_BLOCK_MINUTES || block.minutes > MAX_BLOCK_MINUTES) {
    return null;
  }
  let id = typeof block.id === "string" && block.id.trim() ? block.id : createPhaseId();
  if (seenIds.has(id)) id = createPhaseId();
  seenIds.add(id);
  return { id, type: block.type, minutes: block.minutes };
}

function parseStoredBlocks(raw) {
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.blocks)) return null;
  const seenIds = new Set();
  const blocks = parsed.blocks.map((block) => normalizeBlock(block, seenIds)).filter(Boolean);
  return blocks.length > 0 ? blocks : null;
}

function loadSchedule() {
  try {
    const storedBlocks = parseStoredBlocks(localStorage.getItem(SCHEDULE_KEY));
    const revision = readDefaultsRevision();
    const defaults = defaultBlocks();

    if (!storedBlocks) {
      writeDefaultsRevision(DEFAULTS_REVISION);
      return buildPhases(defaults);
    }

    // Old installs kept the previous raise-first default in localStorage after the
    // schedule changed. Treat that stored default as stale and move to the new one.
    if (revision < DEFAULTS_REVISION && blocksMatch(storedBlocks, legacyDefaultBlocks())) {
      writeDefaultsRevision(DEFAULTS_REVISION);
      try {
        localStorage.removeItem(SCHEDULE_KEY);
      } catch {
        // Storage can be blocked.
      }
      return buildPhases(defaults);
    }

    if (revision < DEFAULTS_REVISION) writeDefaultsRevision(DEFAULTS_REVISION);
    return buildPhases(storedBlocks);
  } catch {
    writeDefaultsRevision(DEFAULTS_REVISION);
    return buildPhases(defaultBlocks());
  }
}

function persistSchedule() {
  const snapshot = {
    blocks: phases.map((phase) => ({ id: phase.id, type: phase.type, minutes: phase.minutes })),
  };
  try {
    localStorage.setItem(SCHEDULE_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage can be blocked. The edited schedule still lasts for this visit.
  }
}

function isUsableSnapshot(value) {
  if (!value || typeof value !== "object") return false;
  const indexOk = Number.isInteger(value.phaseIndex) && value.phaseIndex >= 0 && value.phaseIndex < phases.length;
  const idOk = typeof value.phaseId === "string" && phases.some((phase) => phase.id === value.phaseId);
  if (!indexOk && !idOk) return false;
  if (!Number.isInteger(value.round) || value.round < 1 || value.round > 10000) return false;
  if (typeof value.running !== "boolean") return false;
  if (typeof value.remainingMs !== "number" || !Number.isFinite(value.remainingMs) || value.remainingMs < 0) {
    return false;
  }
  if (value.endsAt !== null && (typeof value.endsAt !== "number" || !Number.isFinite(value.endsAt))) return false;
  if (value.running && typeof value.endsAt !== "number") return false;
  if (typeof value.sound !== "boolean" || typeof value.autoStart !== "boolean") return false;
  return true;
}

function resolvePhaseIndex(snapshot) {
  if (typeof snapshot.phaseId === "string") {
    const byId = phases.findIndex((phase) => phase.id === snapshot.phaseId);
    if (byId >= 0) return byId;
  }
  if (Number.isInteger(snapshot.phaseIndex) && snapshot.phaseIndex >= 0 && snapshot.phaseIndex < phases.length) {
    return snapshot.phaseIndex;
  }
  return 0;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return freshState();
    const parsed = JSON.parse(raw);
    if (!isUsableSnapshot(parsed)) return freshState();

    const phaseIdStillExists =
      typeof parsed.phaseId === "string" && phases.some((phase) => phase.id === parsed.phaseId);

    // After the default schedule changed, old snapshots often pointed at raise-15 /
    // lower-10 (or an index into the old order). Those phases are gone, so start
    // clean instead of mapping a stale index onto the new cycle.
    if (!phaseIdStillExists) {
      const sound = typeof parsed.sound === "boolean" ? parsed.sound : true;
      const autoStart = typeof parsed.autoStart === "boolean" ? parsed.autoStart : true;
      const next = freshState();
      next.sound = sound;
      next.autoStart = autoStart;
      return next;
    }

    parsed.phaseIndex = resolvePhaseIndex(parsed);
    parsed.phaseId = phases[parsed.phaseIndex].id;
    if (!parsed.running) {
      const maxMs = phaseDurationMs(phases[parsed.phaseIndex]);
      if (parsed.remainingMs <= 0 || parsed.remainingMs > maxMs) parsed.remainingMs = maxMs;
    }
    return parsed;
  } catch {
    return freshState();
  }
}

function visibleRemainingMs() {
  if (state.running && typeof state.endsAt === "number") {
    return Math.max(0, state.endsAt - Date.now());
  }
  return state.remainingMs;
}

function persist() {
  const snapshot = {
    phaseIndex: state.phaseIndex,
    phaseId: state.phaseId,
    round: state.round,
    running: state.running,
    endsAt: state.endsAt,
    remainingMs: visibleRemainingMs(),
    sound: state.sound,
    autoStart: state.autoStart,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage can be blocked. The timer still runs for this visit.
  }
}

function formatClock(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function spokenRemaining(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const minuteWord = minutes === 1 ? "minute" : "minutes";
  const secondWord = seconds === 1 ? "second" : "seconds";
  return `${minutes} ${minuteWord} and ${seconds} ${secondWord} remaining`;
}

function stepForward({ startIfAllowed, previousEndsAt }) {
  const nextIndex = (state.phaseIndex + 1) % phases.length;
  if (nextIndex === 0) state.round += 1;

  state.phaseIndex = nextIndex;
  state.phaseId = phases[nextIndex].id;
  const nextPhase = phases[nextIndex];
  const durationMs = phaseDurationMs(nextPhase);
  const shouldRun = startIfAllowed && state.autoStart && !isDeskPhase(nextPhase);

  if (!shouldRun) {
    state.running = false;
    state.endsAt = null;
    state.remainingMs = durationMs;
    return nextPhase;
  }

  const endsAt = previousEndsAt + durationMs;
  if (endsAt <= Date.now()) {
    state.running = false;
    state.endsAt = null;
    state.remainingMs = durationMs;
    return nextPhase;
  }

  state.running = true;
  state.endsAt = endsAt;
  state.remainingMs = endsAt - Date.now();
  return nextPhase;
}

function finishCurrentPhase() {
  const previousEndsAt = typeof state.endsAt === "number" ? state.endsAt : Date.now();
  const overdueMs = Math.max(0, Date.now() - previousEndsAt);
  const nextPhase = stepForward({
    startIfAllowed: overdueMs < AWAY_THRESHOLD_MS,
    previousEndsAt,
  });
  persist();
  render();
  announcePhase(nextPhase);
}

function toggleTimer() {
  if (state.running) {
    state.remainingMs = visibleRemainingMs();
    state.running = false;
    state.endsAt = null;
    persist();
    render();
    return;
  }

  if (state.remainingMs <= 0) {
    finishCurrentPhase();
    return;
  }

  requestNotificationPermission();
  unlockAudio();
  state.running = true;
  state.endsAt = Date.now() + state.remainingMs;
  persist();
  render();
}

function skipPhase() {
  unlockAudio();
  const nextPhase = stepForward({ startIfAllowed: false, previousEndsAt: Date.now() });
  persist();
  render();
  announcePhase(nextPhase);
}

function closeResetMenu() {
  resetMenuIsOpen = false;
  resetMenuPanel.hidden = true;
  resetButton.setAttribute("aria-expanded", "false");
}

function openResetMenu() {
  resetMenuIsOpen = true;
  resetMenuPanel.hidden = false;
  resetButton.setAttribute("aria-expanded", "true");
  disarmResetCycleConfirm();
}

function toggleResetMenu() {
  if (resetMenuIsOpen) {
    closeResetMenu();
    return;
  }
  openResetMenu();
}

function disarmResetCycleConfirm() {
  window.clearTimeout(resetConfirmTimeoutId);
  resetCycleIsArmed = false;
  resetCycleButton.textContent = "Reset Cycle";
}

function resetStep() {
  closeResetMenu();
  disarmResetCycleConfirm();
  const phase = currentPhase();
  const durationMs = phaseDurationMs(phase);
  state.running = false;
  state.endsAt = null;
  state.remainingMs = durationMs;
  persist();
  render();
  liveRegion.textContent = `Step reset. ${phase.instruction} is back to ${formatClock(durationMs)}.`;
}

function resetCycle() {
  if (!resetCycleIsArmed) {
    resetCycleIsArmed = true;
    resetCycleButton.textContent = "Reset cycle?";
    window.clearTimeout(resetConfirmTimeoutId);
    resetConfirmTimeoutId = window.setTimeout(() => {
      disarmResetCycleConfirm();
    }, RESET_CONFIRM_MS);
    return;
  }

  disarmResetCycleConfirm();
  closeResetMenu();
  const sound = state.sound;
  const autoStart = state.autoStart;
  state = freshState();
  state.sound = sound;
  state.autoStart = autoStart;
  paintedPhaseIndex = -1;
  persist();
  render();
  const firstPhase = phases[0];
  liveRegion.textContent = `Cycle reset. ${firstPhase.instruction} is ready when you start.`;
}

function rememberScheduleEdit() {
  state.phaseIndex = Math.max(0, phases.findIndex((phase) => phase.id === state.phaseId));
  state.phaseId = phases[state.phaseIndex].id;
  paintedPhaseIndex = -1;
  persistSchedule();
  persist();
  renderScheduleEditor();
  render();
}

function updateBlock(id, changes) {
  const index = phases.findIndex((phase) => phase.id === id);
  if (index < 0) return;
  const current = phases[index];
  const nextType = changes.type ?? current.type;
  const nextMinutes = changes.minutes ?? current.minutes;
  if (!PHASE_TYPES.includes(nextType)) return;
  if (!Number.isInteger(nextMinutes) || nextMinutes < MIN_BLOCK_MINUTES || nextMinutes > MAX_BLOCK_MINUTES) return;
  if (nextType === current.type && nextMinutes === current.minutes) return;

  const wasCurrent = state.phaseId === id;
  const elapsedMs = wasCurrent ? phaseDurationMs(current) - visibleRemainingMs() : 0;
  phases[index] = createPhase(id, nextType, nextMinutes);

  if (wasCurrent) {
    const newDurationMs = phaseDurationMs(phases[index]);
    const remainingMs = Math.max(0, Math.min(newDurationMs, newDurationMs - elapsedMs));
    state.remainingMs = remainingMs;
    if (state.running) state.endsAt = Date.now() + remainingMs;
  }

  rememberScheduleEdit();
}

function moveBlock(id, direction) {
  const index = phases.findIndex((phase) => phase.id === id);
  const targetIndex = index + direction;
  if (index < 0 || targetIndex < 0 || targetIndex >= phases.length) return;
  const [block] = phases.splice(index, 1);
  phases.splice(targetIndex, 0, block);
  rememberScheduleEdit();
}

function removeBlock(id) {
  if (phases.length === 1) return;
  const index = phases.findIndex((phase) => phase.id === id);
  if (index < 0) return;
  const removingCurrent = state.phaseId === id;
  phases.splice(index, 1);
  if (removingCurrent) {
    const nextIndex = Math.min(index, phases.length - 1);
    state.phaseIndex = nextIndex;
    state.phaseId = phases[nextIndex].id;
    state.running = false;
    state.endsAt = null;
    state.remainingMs = phaseDurationMs(phases[nextIndex]);
    paintedPhaseIndex = -1;
    persistSchedule();
    persist();
    renderScheduleEditor();
    render();
    return;
  }
  rememberScheduleEdit();
}

function addBlock() {
  phases.push(createPhase(createPhaseId(), "focus", 25));
  rememberScheduleEdit();
}

function restoreDefaultSchedule() {
  const sound = state.sound;
  const autoStart = state.autoStart;
  phases = buildPhases(defaultBlocks());
  state = freshState();
  state.sound = sound;
  state.autoStart = autoStart;
  paintedPhaseIndex = -1;
  persistSchedule();
  persist();
  renderScheduleEditor();
  render();
  liveRegion.textContent = "Schedule restored.";
}

function announcePhase(phase) {
  liveRegion.textContent = phase.notificationBody;
  playChime(phase.type);
  showTransitionNotification(phase);
  instruction.classList.remove("is-settling");
  void instruction.offsetWidth;
  instruction.classList.add("is-settling");
  if (!scheduleEditor.hidden) renderScheduleEditor();
}

function render() {
  const phase = currentPhase();
  const phaseChanged = paintedPhaseIndex !== state.phaseIndex;
  paintedPhaseIndex = state.phaseIndex;
  document.body.dataset.phase = phase.type;

  if (phaseChanged) {
    renderInstruction(phase);
    renderCycle();
    markCurrentScheduleRow();
  }

  kicker.textContent = `${phase.kicker} · ${phase.minutes} min`;
  const remainingMs = visibleRemainingMs();
  const clock = formatClock(remainingMs);
  timeDisplay.textContent = clock;
  timeDisplay.setAttribute("aria-label", spokenRemaining(remainingMs));

  const durationMs = phaseDurationMs(phase);
  const elapsedRatio = durationMs === 0 ? 0 : 1 - remainingMs / durationMs;
  const elapsedPercent = Math.round(Math.min(100, Math.max(0, elapsedRatio * 100)));
  progressFill.style.transform = `scaleX(${elapsedPercent / 100})`;
  progressBar.setAttribute("aria-valuenow", String(elapsedPercent));

  startButton.textContent = state.running ? "Pause" : "Start";
  startButton.setAttribute("aria-label", state.running ? "Pause timer" : "Start timer");
  roundLabel.textContent = `Round ${state.round}`;
  upNext.textContent = describeUpNext();
  document.title = state.running ? `${clock} · ${phase.instruction}` : `Paused · ${clock} · ${phase.instruction}`;

  autoStartInput.checked = state.autoStart;
  soundToggle.setAttribute("aria-pressed", String(state.sound));
  soundToggle.textContent = state.sound ? "Sound on" : "Sound off";
  renderNotifyButton();
  renderNotificationNote();
}

function describeUpNext() {
  const nextIndex = (state.phaseIndex + 1) % phases.length;
  const nextPhase = phases[nextIndex];
  const roundNote = nextIndex === 0 ? ` · round ${state.round + 1}` : "";
  return `Up next · ${nextPhase.instruction} · ${nextPhase.minutes} min${roundNote}`;
}

function renderInstruction(phase) {
  instruction.replaceChildren();
  if (isDeskPhase(phase)) {
    const arrow = document.createElement("span");
    arrow.className = "arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = phase.type === "raise" ? "↑" : "↓";
    instruction.append(arrow);
  }
  instruction.append(document.createTextNode(phase.instruction));
}

function renderCycle() {
  cycleList.replaceChildren();
  phases.forEach((phase, index) => {
    const item = document.createElement("li");
    item.className = "cycle-item";
    if (index === state.phaseIndex) item.classList.add("is-current");
    if (index < state.phaseIndex) item.classList.add("is-done");
    item.title = `${phase.instruction}, ${phase.minutes} minutes`;
    if (index === state.phaseIndex) item.setAttribute("aria-current", "step");

    const label = document.createElement("span");
    label.className = "cycle-chip-label";
    label.textContent = phase.chipLabel;

    const minutes = document.createElement("span");
    minutes.className = "cycle-chip-minutes";
    minutes.textContent = String(phase.minutes);

    item.append(label, minutes);
    cycleList.append(item);
  });

  cycleList.querySelector(".is-current")?.scrollIntoView({ inline: "center", block: "nearest" });
}

function notificationsAreAvailable() {
  return "Notification" in window;
}

function renderNotifyButton() {
  if (!notificationsAreAvailable()) {
    notifyButton.textContent = "Notifications unavailable";
    notifyButton.setAttribute("aria-pressed", "false");
    notifyButton.disabled = true;
    return;
  }

  notifyButton.disabled = false;
  if (Notification.permission === "granted") {
    notifyButton.textContent = "Notifications on";
    notifyButton.setAttribute("aria-pressed", "true");
    return;
  }
  if (Notification.permission === "denied") {
    notifyButton.textContent = "Notifications blocked";
    notifyButton.setAttribute("aria-pressed", "false");
    return;
  }
  notifyButton.textContent = "Enable notifications";
  notifyButton.setAttribute("aria-pressed", "false");
}

function renderNotificationNote() {
  if (!("Notification" in window)) {
    notificationNote.hidden = false;
    notificationNote.textContent = "This browser has no notifications. Leave the tab open to see each change.";
    return;
  }
  if (Notification.permission === "granted") {
    notificationNote.hidden = true;
    notificationNote.textContent = "";
    return;
  }
  if (Notification.permission === "denied") {
    notificationNote.hidden = false;
    notificationNote.textContent =
      "Notifications are blocked for this site. Allow them from the lock icon in the address bar, then reload.";
    return;
  }
  notificationNote.hidden = false;
  notificationNote.textContent = "Enable notifications to get a prompt at every block, including when the desk should move.";
}

function renderScheduleEditor() {
  scheduleRows.replaceChildren();
  phases.forEach((phase, index) => {
    const row = document.createElement("li");
    row.className = "schedule-row";
    row.dataset.id = phase.id;
    if (phase.id === state.phaseId) row.classList.add("is-current");

    const typeSelect = document.createElement("select");
    typeSelect.setAttribute("aria-label", `Block ${index + 1} type`);
    PHASE_TYPES.forEach((type) => {
      const option = document.createElement("option");
      option.value = type;
      option.textContent = PHASE_COPY[type].instruction;
      option.selected = type === phase.type;
      typeSelect.append(option);
    });
    typeSelect.addEventListener("change", () => updateBlock(phase.id, { type: typeSelect.value }));

    const minutesInput = document.createElement("input");
    minutesInput.type = "number";
    minutesInput.min = String(MIN_BLOCK_MINUTES);
    minutesInput.max = String(MAX_BLOCK_MINUTES);
    minutesInput.step = "1";
    minutesInput.inputMode = "numeric";
    minutesInput.value = String(phase.minutes);
    minutesInput.setAttribute("aria-label", `${phase.instruction} minutes`);
    minutesInput.addEventListener("change", () => {
      const minutes = Number(minutesInput.value);
      if (!Number.isInteger(minutes) || minutes < MIN_BLOCK_MINUTES || minutes > MAX_BLOCK_MINUTES) {
        minutesInput.value = String(phase.minutes);
        return;
      }
      updateBlock(phase.id, { minutes });
    });

    const actions = document.createElement("div");
    actions.className = "row-actions";
    actions.append(
      createRowButton("↑", "Move block earlier", index === 0, () => moveBlock(phase.id, -1)),
      createRowButton("↓", "Move block later", index === phases.length - 1, () => moveBlock(phase.id, 1)),
      createRowButton("Remove", "Remove block", phases.length === 1, () => removeBlock(phase.id)),
    );

    row.append(typeSelect, minutesInput, actions);
    scheduleRows.append(row);
  });
}

function createRowButton(label, accessibleName, disabled, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mini-button";
  button.textContent = label;
  button.setAttribute("aria-label", accessibleName);
  button.disabled = disabled;
  button.addEventListener("click", onClick);
  return button;
}

function markCurrentScheduleRow() {
  if (scheduleEditor.hidden) return;
  scheduleRows.querySelectorAll(".schedule-row").forEach((row) => {
    row.classList.toggle("is-current", row.dataset.id === state.phaseId);
  });
}

function toggleScheduleEditor() {
  const willOpen = scheduleEditor.hidden;
  scheduleEditor.hidden = !willOpen;
  scheduleToggle.setAttribute("aria-expanded", String(willOpen));
  scheduleToggle.textContent = willOpen ? "Close schedule" : "Edit schedule";
  if (willOpen) renderScheduleEditor();
}

function getAudioContext() {
  if (audioContext) return audioContext;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  audioContext = new AudioContextClass();
  return audioContext;
}

function unlockAudio() {
  const context = getAudioContext();
  if (context && context.state === "suspended") context.resume();
}

function chimeNotes(phaseType) {
  if (phaseType === "raise") {
    return [
      { frequency: 523.25, duration: 0.22 },
      { frequency: 659.25, duration: 0.22 },
      { frequency: 783.99, duration: 0.42 },
    ];
  }
  if (phaseType === "lower") {
    return [
      { frequency: 783.99, duration: 0.22 },
      { frequency: 659.25, duration: 0.22 },
      { frequency: 523.25, duration: 0.42 },
    ];
  }
  if (phaseType === "break") {
    return [
      { frequency: 440, duration: 0.18 },
      { frequency: 554.37, duration: 0.34 },
    ];
  }
  return [{ frequency: 659.25, duration: 0.3 }];
}

function playChime(phaseType) {
  if (!state.sound) return;
  try {
    const context = getAudioContext();
    if (!context) return;
    if (context.state === "suspended") context.resume();

    const startAt = context.currentTime + 0.02;
    chimeNotes(phaseType).forEach((note, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = note.frequency;
      const noteStart = startAt + index * 0.14;
      gain.gain.setValueAtTime(0.0001, noteStart);
      gain.gain.exponentialRampToValueAtTime(0.09, noteStart + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + note.duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(noteStart);
      oscillator.stop(noteStart + note.duration + 0.02);
    });
  } catch {
    // Autoplay can block audio until the next click.
  }
}

function requestNotificationPermission() {
  if (!notificationsAreAvailable() || Notification.permission !== "default") return;
  Notification.requestPermission()
    .then(() => {
      renderNotifyButton();
      renderNotificationNote();
    })
    .catch(() => {
      notificationNote.hidden = false;
      notificationNote.textContent = "The browser blocked notification permission.";
    });
}

function enableNotifications() {
  if (!notificationsAreAvailable()) {
    renderNotificationNote();
    return;
  }
  if (Notification.permission === "granted") return;
  Notification.requestPermission()
    .then((permission) => {
      renderNotifyButton();
      renderNotificationNote();
      if (permission === "granted") {
        showNotification("Notifications on", "Pomodesko will ping you at every block.", false);
      }
    })
    .catch(() => {
      notificationNote.hidden = false;
      notificationNote.textContent = "The browser blocked notification permission.";
    });
}

function showTransitionNotification(phase) {
  showNotification(phase.notificationTitle, phase.notificationBody, true);
}

function showNotification(title, body, requireInteraction) {
  if (!notificationsAreAvailable() || Notification.permission !== "granted") {
    renderNotificationNote();
    return;
  }
  try {
    const notification = new Notification(title, {
      body,
      tag: "pomodesko-phase",
      renotify: true,
      requireInteraction,
      silent: false,
      icon: new URL("favicon.svg", window.location.href).href,
    });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
  } catch {
    notificationNote.hidden = false;
    notificationNote.textContent = "The browser blocked that notification.";
  }
}

function onTick() {
  if (state.running && typeof state.endsAt === "number" && Date.now() >= state.endsAt) {
    finishCurrentPhase();
    return;
  }
  render();
}

function bindEvents() {
  startButton.addEventListener("click", toggleTimer);
  skipButton.addEventListener("click", skipPhase);
  resetButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleResetMenu();
  });
  resetStepButton.addEventListener("click", (event) => {
    event.stopPropagation();
    resetStep();
  });
  resetCycleButton.addEventListener("click", (event) => {
    event.stopPropagation();
    resetCycle();
  });
  document.addEventListener("click", (event) => {
    if (!resetMenuIsOpen) return;
    const target = event.target;
    if (target instanceof Node && resetButton.parentElement?.contains(target)) return;
    closeResetMenu();
    disarmResetCycleConfirm();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && resetMenuIsOpen) {
      closeResetMenu();
      disarmResetCycleConfirm();
      resetButton.focus();
      return;
    }
    if (event.code !== "Space") return;
    const tag = event.target instanceof Element ? event.target.tagName : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "A") return;
    event.preventDefault();
    toggleTimer();
  });
  notifyButton.addEventListener("click", enableNotifications);
  scheduleToggle.addEventListener("click", toggleScheduleEditor);
  addBlockButton.addEventListener("click", addBlock);
  restoreScheduleButton.addEventListener("click", restoreDefaultSchedule);
  soundToggle.addEventListener("click", () => {
    state.sound = !state.sound;
    if (state.sound) unlockAudio();
    persist();
    render();
  });
  autoStartInput.addEventListener("change", () => {
    state.autoStart = autoStartInput.checked;
    persist();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (state.running && typeof state.endsAt === "number" && Date.now() >= state.endsAt) {
      finishCurrentPhase();
      return;
    }
    render();
  });
  window.addEventListener("beforeunload", persist);
  window.addEventListener("pagehide", persist);
}

function startApp() {
  phases = loadSchedule();
  state = loadState();
  bindEvents();
  if (state.running && typeof state.endsAt === "number" && Date.now() >= state.endsAt) {
    finishCurrentPhase();
  } else {
    if (state.running && typeof state.endsAt === "number") {
      state.remainingMs = Math.max(0, state.endsAt - Date.now());
    }
    render();
  }
  window.setInterval(onTick, TICK_MS);
}

startApp();
