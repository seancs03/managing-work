const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("app.js", "utf8");
const seasonProgramContext = vm.createContext({});
vm.runInContext(fs.readFileSync("workout-season-2.js", "utf8"), seasonProgramContext);
const seasonTwoProgram = JSON.parse(JSON.stringify(seasonProgramContext.WORKOUT_SEASON_2));
const substitutionProgramContext = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync("workout-substitutions.js", "utf8"), substitutionProgramContext);
const workoutSubstitutions = JSON.parse(JSON.stringify(substitutionProgramContext.window.WORKOUT_SUBSTITUTIONS));
const notesProgramContext = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync("workout-notes.js", "utf8"), notesProgramContext);
const workoutNotes = JSON.parse(JSON.stringify(notesProgramContext.window.WORKOUT_NOTES));
test("refresh preserves active shadows but clears completed, removed and deleted workouts", () => {
  const refreshed = [
    { id: "active", status: "in-progress", shadowWorkoutId: "source" },
    { id: "planned", status: "planned", shadowWorkoutId: "source" },
    { id: "finished", status: "completed", shadowWorkoutId: "source" },
    { id: "removed", status: "in-progress", shadowWorkoutId: null },
    { id: "inactive", status: "planned", shadowWorkoutId: "source" },
    { id: "source" },
  ];
  const context = loadFunctions({
    selectedProfile: "sean", storageKey: "profile.sean",
    activeShadowWorkouts: new Set(["active", "planned", "finished", "removed", "deleted"]),
    workouts: [
      { id: "active", status: "in-progress", shadowWorkoutId: "source" },
      { id: "planned", status: "planned", shadowWorkoutId: "source" },
      { id: "finished", status: "in-progress", shadowWorkoutId: "source" },
      { id: "removed", status: "planned", shadowWorkoutId: "missing" },
    ],
    mergePendingCompletions: (_, state) => state,
    localStorage: { setItem() {} },
    loadWorkouts: () => ({ workouts: refreshed, selectedWorkoutId: "active", selectedWeek: 2 }),
    render() {}, storageModeLabel: {}, document: { getElementById: () => ({}) },
    updateBailMeterFromCloud() {},
    showNotice(message) { throw new Error(message); },
  }, ["applyCloudState"]);
  assert.equal(context.applyCloudState({ workouts: refreshed }), true);
  assert.deepEqual(Array.from(context.activeShadowWorkouts), ["active", "planned"]);
  assert.equal(context.workout.id, "active");
  context.workouts[1].status = "completed";
  context.workouts = JSON.parse(JSON.stringify(context.workouts));
  refreshed[1] = { id: "planned", status: "completed", shadowWorkoutId: null };
  assert.equal(context.applyCloudState({ workouts: refreshed }), true);
  assert.equal(context.activeShadowWorkouts.has("planned"), true);
  assert.equal(context.workouts[1].shadowWorkoutId, "source");
});

test("pull refresh requires a deliberate top-edge gesture and shares the refresh action", async () => {
  const handlers = {};
  const classes = new Set();
  const classList = (values) => ({
    add: (value) => values.add(value), remove: (value) => values.delete(value),
    contains: (value) => values.has(value),
    toggle: (value, enabled) => enabled ? values.add(value) : values.delete(value),
  });
  const style = () => ({
    setProperty(key, value) { this[key] = value; },
    removeProperty(key) { delete this[key]; },
  });
  const timers = new Map();
  let nextTimer = 0;
  const timerDelays = new Map();
  const settle = () => { for (const [id, callback] of timers) { timers.delete(id); callback(); } };
  const icon = { style: { removeProperty() {} } };
  const indicator = {
    hidden: true, style: style(),
    querySelector: () => icon,
    classList: classList(classes),
  };
  const shell = { hidden: false, style: style(), classList: classList(new Set()) };
  const body = {};
  let modal = false, calls = 0, release;
  const context = loadFunctions({
    selectedProfile: "sean", refreshWorkoutButton: { disabled: false },
    window: {
      scrollY: 0, getComputedStyle: () => ({ overflowY: "visible" }),
      setTimeout: (callback, delay) => {
        timers.set(++nextTimer, callback);
        timerDelays.set(nextTimer, delay);
        return nextTimer;
      },
      clearTimeout: (id) => timers.delete(id),
    },
    document: {
      body, documentElement: { classList: { add() {} } },
      getElementById: (id) => id === "app-shell" ? shell : indicator,
      querySelector: () => modal ? {} : null,
      addEventListener: (name, handler) => { handlers[name] = handler; },
    },
    refreshWorkoutData: () => { calls++; return new Promise((resolve) => { release = resolve; }); },
  }, ["initializePullToRefresh"]);
  context.initializePullToRefresh();
  const target = { closest: () => null, parentElement: body };
  const event = (y, x = 0) => ({
    target, touches: [{ clientY: y, clientX: x }], cancelable: true,
    preventDefault() { this.prevented = true; },
  });
  handlers.touchstart(event(0));
  handlers.touchmove(event(80));
  await handlers.touchend();
  assert.equal(calls, 0);
  settle();
  assert.equal(shell.classList.contains("pull-refresh-moving"), false);
  handlers.touchstart(event(0));
  handlers.touchmove(event(60));
  const smallPull = parseFloat(shell.style["--pull-distance"]);
  handlers.touchmove(event(160));
  const largePull = parseFloat(shell.style["--pull-distance"]);
  assert.ok(largePull > smallPull);
  assert.ok(largePull - smallPull < 100);
  assert.equal(classes.has("is-ready"), true);
  assert.equal(shell.classList.contains("is-pulling"), true);
  const pending = handlers.touchend();
  assert.equal(calls, 1);
  assert.equal(classes.has("is-refreshing"), true);
  assert.equal(shell.style["--pull-distance"], "64px");
  assert.ok(Array.from(timerDelays.values()).includes(750));
  handlers.touchstart(event(0));
  handlers.touchmove(event(200));
  await handlers.touchend();
  assert.equal(calls, 1);
  release();
  await Promise.resolve();
  assert.equal(classes.has("is-refreshing"), true);
  assert.equal(shell.style["--pull-distance"], "64px");
  settle();
  await pending;
  assert.equal(shell.style["--pull-distance"], "0px");
  settle();
  assert.equal(indicator.hidden, true);
  assert.equal(shell.classList.contains("pull-refresh-moving"), false);
  assert.equal(classes.has("is-refreshing"), false);
  for (const blocked of ["scrolled", "dialog", "input", "horizontal", "cancel", "multitouch"]) {
    context.window.scrollY = blocked === "scrolled" ? 10 : 0;
    modal = blocked === "dialog";
    target.closest = () => blocked === "input" ? {} : null;
    handlers.touchstart(event(0));
    const move = event(180, blocked === "horizontal" ? 250 : 0);
    if (blocked === "multitouch") move.touches.push({ clientY: 180, clientX: 10 });
    handlers.touchmove(move);
    if (blocked === "cancel") handlers.touchcancel();
    await handlers.touchend();
    settle();
    assert.equal(calls, 1, blocked);
  }
  assert.doesNotMatch(fs.readFileSync("index.html", "utf8"), /<span>Pull to refresh/);
});

test("pencil popup loads a draft without changing exercise data", () => {
  const fields = {
    "exercise-edit-name": { setCustomValidity(value) { this.validity = value; }, focus() { this.focused = true; } },
    "exercise-edit-setup": {},
    "exercise-edit-info": {},
  };
  const context = loadFunctions({
    workout: { id: "current" }, exerciseEditDialog: { showModal() { this.open = true; } },
    document: { getElementById: (id) => fields[id] },
  }, ["openExerciseEditor"]);
  const exercise = { id: "bench", name: "Bench", setup: "Seat 4" };
  const snapshot = JSON.stringify(exercise);
  context.openExerciseEditor(exercise, {});
  assert.equal(fields["exercise-edit-name"].value, "Bench");
  assert.equal(fields["exercise-edit-name"].focused, true);
  assert.equal(fields["exercise-edit-setup"].value, "Seat 4");
  assert.equal(fields["exercise-edit-info"].open, true);
  fields["exercise-edit-name"].value = "Draft only";
  assert.equal(JSON.stringify(exercise), snapshot);
  context.openExerciseEditor({ ...exercise, setup: "" }, {});
  assert.equal(fields["exercise-edit-info"].open, false);
  assert.equal(fields["exercise-edit-name"].value, "Bench");
});
test("equipment setup survives normalization, mirroring, isolated edits and undo", () => {
  let id = 0;
  const context = loadFunctions({
    makeId: () => `new-${++id}`, mirroringEnabled: true,
  }, ["normalizeWorkout", "syncWorkoutPlan", "applyWorkoutPlanEdit",
    "stableSerialize", "workoutStructure", "restoreStructuralUndo"]);
  const make = (week) => context.normalizeWorkout({
    id: `week-${week}`, templateId: "upper", templateStartWeek: 1, week,
    exercises: [{ id: `bench-${week}`, planId: "bench", name: "Bench",
      setup: "Seat 4", sets: [{ planId: "set", weight: "80", reps: "8" }] }],
  });
  const weeks = [make(1), make(2), make(3)];
  weeks[2].exercises[0].restTimer = { setId: "active-set", startedAt: 12345 };
  const before = JSON.parse(JSON.stringify({ workouts: weeks }));
  weeks[1].exercises[0].setup = "Seat 6";
  context.applyWorkoutPlanEdit(weeks[1], weeks);
  assert.equal(weeks[0].exercises[0].setup, "Seat 4");
  assert.equal(weeks[2].exercises[0].setup, "Seat 6");
  assert.equal(weeks[2].exercises[0].sets[0].weight, "80");
  assert.deepEqual(weeks[2].exercises[0].restTimer, { setId: "active-set", startedAt: 12345 });
  const after = JSON.parse(JSON.stringify({ workouts: weeks }));
  const restored = context.restoreStructuralUndo({ before, after }, { workouts: weeks });
  assert.equal(restored.workouts.find((item) => item.week === 2).exercises[0].setup, "Seat 4");
  context.mirroringEnabled = false;
  weeks[1].exercises[0].setup = "";
  context.applyWorkoutPlanEdit(weeks[1], weeks);
  context.syncWorkoutPlan(weeks[0], weeks, false);
  assert.equal(weeks[1].exercises[0].setup, "");
  assert.equal(weeks[2].exercises[0].setup, "Seat 6");
  assert.deepEqual(weeks[2].exercises[0].restTimer, { setId: "active-set", startedAt: 12345 });
  assert.equal(context.normalizeWorkout({ exercises: [{ setup: 5 }] }).exercises[0].setup, "");
  assert.equal(context.normalizeWorkout({ exercises: [{ setup: "x".repeat(400) }] }).exercises[0].setup.length, 300);
  assert.equal(context.normalizeWorkout({}).season, 1);
  assert.equal(context.normalizeWorkout({ season: 2 }).season, 2);
  const newWeeks = [make(1)];
  context.createWorkout = (title, templateId, templateStartWeek) => ({
    id: `created-${++id}`, title, templateId, templateStartWeek, exercises: [],
  });
  context.syncWorkoutPlan(newWeeks[0], newWeeks, true);
  assert.equal(newWeeks.length, 12);
  assert.equal(newWeeks[11].exercises[0].setup, "Seat 4");
  assert.equal(newWeeks[11].exercises[0].restTimer, null);
});

test("Season 2 uses the canonical 12-week plan instead of Season 1's exercises", () => {
  let id = 0;
  const firstCanonicalWorkout = seasonTwoProgram.workouts[0];
  const existingSeasonTwo = [{
    id: "old-season-two-upper", season: 2, week: 1, title: firstCanonicalWorkout.title,
    templateId: "old-season-two-template", status: "planned",
    exercises: [{
      id: "old-bench", planId: "old-bench-plan", name: firstCanonicalWorkout.exercises[0].name,
      sets: [
        { id: "old-set-1", weight: "80", reps: "8", rpe: "8" },
        { id: "old-set-2", weight: "85", reps: "7", rpe: "9" },
        { id: "old-set-3", weight: "90", reps: "5", rpe: "10" },
      ],
    }, {
      id: "wrong-season-one-exercise", planId: "wrong-plan", name: "Exercise from Season 1",
      sets: [{ id: "wrong-set", weight: "999", reps: "1", rpe: "10" }],
    }],
  }];
  const seasonOne = [{
    id: "season-one-workout", season: 1, week: 1, title: "Personal plan",
    exercises: [{ name: "Season 1 only exercise", sets: [{ weight: "100", reps: "3" }] }],
  }];
  const context = loadFunctions({
    workouts: [...seasonOne, ...existingSeasonTwo],
    WORKOUT_SEASON_2: seasonTwoProgram,
    makeId: () => `generated-${++id}`,
  }, ["createSeasonTwoWorkouts", "ensureSeasonTwoPlan", "createWorkout",
    "syncWorkoutPlan", "prepareWorkoutTemplates"]);

  assert.equal(context.ensureSeasonTwoPlan(context.workouts), true);
  const created = context.workouts.filter((item) => item.season === 2);
  assert.equal(created.length, 60);
  assert.deepEqual([...new Set(created.map((item) => item.week))], Array.from({ length: 12 }, (_, i) => i + 1));
  assert.deepEqual(context.workouts.filter((item) => item.season === 1), seasonOne);
  assert.equal(created[0].id, "old-season-two-upper");
  assert.equal(created[0].seasonPlanId, seasonTwoProgram.version);
  assert.equal(created[0].exercises[0].sets.length, 2);
  assert.equal(created[0].exercises[0].sets[0].weight, "80");
  assert.equal(created[0].exercises[0].sets[1].reps, "7");
  assert.equal(created[0].exercises.some((exercise) => exercise.name === "Exercise from Season 1"), false);
  assert.equal(created[0].exercises[1].name, firstCanonicalWorkout.exercises[1].name);
  assert.equal(created[0].exercises[1].sets[0].weight, "");
  assert.equal(created[0].planCustomized, false);
  assert.equal(created[5].planCustomized, true);

  for (const workout of created) {
    const expected = seasonTwoProgram.workouts.find((plan) =>
      plan.week === workout.week && plan.title === workout.title);
    assert.ok(expected);
    assert.deepEqual(workout.exercises.map((exercise) => ({
      name: exercise.name, sets: exercise.sets.length,
    })), expected.exercises);
    assert.equal(workout.shadowWorkoutId, null);
    assert.equal(workout.seasonPlanId, seasonTwoProgram.version);
  }
  const beforeReload = created.map((workout) => JSON.stringify(workout.exercises));
  context.prepareWorkoutTemplates(created);
  assert.deepEqual(created.map((workout) => JSON.stringify(workout.exercises)), beforeReload);
  assert.equal(context.ensureSeasonTwoPlan(context.workouts), false);
});

test("workout template edits and legacy template grouping stay within their season", () => {
  let id = 0;
  const context = loadFunctions({
    makeId: () => `generated-${++id}`, mirroringEnabled: true,
    createWorkout: (title, templateId, templateStartWeek, season) => ({
      id: `created-${++id}`, title, templateId, templateStartWeek, season, exercises: [],
    }),
  }, ["syncWorkoutPlan", "prepareWorkoutTemplates"]);
  const seasonOne = {
    id: "one", season: 1, week: 2, templateId: "shared", templateStartWeek: 1,
    title: "Upper", exercises: [{ id: "one-exercise", planId: "old", name: "Old", sets: [] }],
  };
  const seasonTwoSource = {
    id: "two-source", season: 2, week: 1, templateId: "shared", templateStartWeek: 1,
    title: "Upper", exercises: [{ id: "two-exercise", planId: "new", name: "New", sets: [] }],
  };
  const seasonTwoPeer = {
    id: "two-peer", season: 2, week: 2, templateId: "shared", templateStartWeek: 1,
    title: "Upper", exercises: [{ id: "two-peer-exercise", planId: "new", name: "Old", sets: [] }],
  };
  context.syncWorkoutPlan(seasonTwoSource, [seasonOne, seasonTwoSource, seasonTwoPeer], false);
  assert.equal(seasonOne.exercises[0].name, "Old");
  assert.equal(seasonTwoPeer.exercises[0].name, "New");

  const legacy = [1, 2].map((season) => ({
    id: `legacy-${season}`, season, week: 1, title: "Upper",
    templateEndWeek: 1, exercises: [],
  }));
  context.prepareWorkoutTemplates(legacy);
  assert.notEqual(legacy[0].templateId, legacy[1].templateId);
});

test("saved profiles migrate old workouts and replace outdated Season 2 plans", () => {
  const legacyState = {
    selectedWorkoutId: "legacy", selectedWeek: 1,
    workouts: [{
      id: "legacy", templateId: "legacy-template", templateStartWeek: 1,
      templateEndWeek: 1, title: "Upper", week: 1, status: "planned",
      exercises: [],
    }],
  };
  const loadWithState = (state) => loadFunctions({
    selectedProfile: "sean", selectedWeek: 1, selectedSeason: 1,
    storageKey: "profile.sean", localStorage: { getItem: () => JSON.stringify(state) },
    WORKOUT_SEASON_2: seasonTwoProgram,
    makeId: () => "generated", showNotice(message) { throw new Error(message); },
  }, ["createWorkout", "createSeasonTwoWorkouts", "ensureSeasonTwoPlan",
    "normalizeWorkout", "syncWorkoutPlan", "prepareWorkoutTemplates", "loadWorkouts"])
    .loadWorkouts();

  const migrated = loadWithState(legacyState);
  assert.equal(migrated.selectedSeason, 1);
  assert.equal(migrated.workouts[0].season, 1);
  assert.equal(migrated.needsSave, true);

  const seasonTwo = loadWithState({
    ...legacyState, selectedSeason: 2,
    selectedWorkoutId: "season-two",
    workouts: [
      { ...legacyState.workouts[0], season: 1 },
      {
        ...legacyState.workouts[0], id: "season-two", season: 2,
        title: seasonTwoProgram.workouts[0].title,
      },
    ],
  });
  assert.equal(seasonTwo.selectedSeason, 2);
  assert.equal(seasonTwo.selectedWorkoutId, "season-two");
  assert.ok(seasonTwo.workouts.every((item) => item.season === 1 || item.season === 2));
  assert.equal(seasonTwo.workouts.filter((item) => item.season === 2).length, 60);
  assert.equal(seasonTwo.workouts.find((item) => item.id === "season-two").seasonPlanId, seasonTwoProgram.version);
});

test("season selector only offers Seasons 1 and 2 at a compact width", () => {
  const seasonSelect = {
    options: [],
    replaceChildren() { this.options = []; },
    append(option) { this.options.push(option); },
  };
  const context = loadFunctions({
    selectedSeason: 2, seasonSelect, document: { createElement: () => ({}) },
  }, ["renderSeasonOptions"]);
  context.renderSeasonOptions();
  assert.deepEqual(seasonSelect.options.map((option) => option.textContent), ["Season 1", "Season 2"]);
  assert.equal(seasonSelect.value, "2");
  const styles = fs.readFileSync("styles.css", "utf8");
  assert.match(styles, /\.season-select\s*\{[^}]*width:\s*96px/s);
  assert.match(styles, /@media \(max-width: 480px\)\s*\{[\s\S]*?\.week-heading\s*\{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(styles, /\.week-heading #week-select\s*\{[^}]*width:\s*83px/s);
  assert.match(styles, /\.week-heading \.season-select\s*\{[^}]*width:\s*104px/s);
  assert.doesNotMatch(styles, /\.week-heading h2\s*\{[^}]*flex-basis:\s*100%/s);
});

test("BAIL meter follows the active season for both profiles and restores prior season totals", () => {
  const bailMeterValues = { sean: 0, kick: 0 };
  const bailMeterAvailable = { sean: false, kick: false };
  const bailMeterSeasons = { sean: 1, kick: 1 };
  const bailMeterStates = { sean: null, kick: null };
  const bailMeterCounts = { sean: { textContent: "" }, kick: { textContent: "" } };
  const bailMeterBars = {
    sean: { style: {}, title: "" },
    kick: { style: {}, title: "" },
  };
  const bailMeterSection = { setAttribute() {} };
  const stateFor = (countOne, countTwo) => ({
    selectedSeason: 1,
    workouts: [
      { season: 1, exercises: Array.from({ length: countOne }, () => ({ bailed: true })) },
      { season: 2, exercises: Array.from({ length: countTwo }, () => ({ bailed: true })) },
    ],
  });
  const context = loadFunctions({
    selectedSeason: 2, bailMeterValues, bailMeterAvailable, bailMeterSeasons, bailMeterStates,
    bailMeterCounts, bailMeterBars, bailMeterSection,
  }, ["getBailMeterSeason", "countBailedExercises", "renderBailMeter", "updateBailMeterFromCloud"]);

  context.updateBailMeterFromCloud("sean", stateFor(2, 0));
  context.updateBailMeterFromCloud("kick", stateFor(41, 0));
  assert.equal(bailMeterValues.sean, 0);
  assert.equal(bailMeterValues.kick, 0);
  assert.equal(bailMeterSeasons.sean, 2);
  assert.equal(bailMeterSeasons.kick, 2);
  assert.equal(bailMeterAvailable.kick, true);

  context.selectedSeason = 1;
  context.renderBailMeter();
  assert.equal(bailMeterValues.sean, 2);
  assert.equal(bailMeterValues.kick, 41);
  assert.equal(bailMeterSeasons.kick, 1);
  assert.equal(bailMeterCounts.kick.textContent, "41");

  context.selectedSeason = 2;
  context.renderBailMeter();
  assert.equal(bailMeterValues.sean, 0);
  assert.equal(bailMeterValues.kick, 0);
});

test("saving a workout persists the selected season for later sessions", () => {
  const storage = new Map();
  const context = loadFunctions({
    selectedProfile: "sean", storageKey: "profile.sean", PROFILE_STORAGE_PREFIX: "profile.",
    workouts: [{ id: "season-two-week-3", season: 2 }],
    selectedWorkoutId: "season-two-week-3", selectedWeek: 3, selectedSeason: 2,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    cloudEnabled: false, pendingStructuralUndo: null,
    updateBailMeterFromCloud() {},
    setNoticeHidden() {}, updateUndoButton() {}, showNotice(message) { throw new Error(message); },
  }, ["readPendingCompletions", "serializeWorkoutState", "saveWorkout"]);

  context.saveWorkout();

  assert.equal(JSON.parse(storage.get("profile.sean")).selectedSeason, 2);
  assert.equal(context.serializeWorkoutState().selectedSeason, 2);
});

test("exercise history includes logged days and blank Week 1 sets without changing state", () => {
  const exercise = { planId: "bench", name: "Bench", sets: [] };
  const make = (week, sets, overrides = {}) => ({
    templateId: "upper", week, title: "Upper",
    exercises: [{ ...exercise, sets }], ...overrides,
  });
  const current = make(4, []);
  const workouts = [make(1, [{ weight: "BW", reps: "10" }]),
    make(3, [{ weight: "" }, { weight: "7.5E", myoReps: "2" }]),
    make(2, []), current, make(5, [{ weight: "100" }], { templateId: "lower" })];
  const snapshot = JSON.stringify(workouts);
  const context = loadFunctions({}, ["findMatchingExercise", "getExerciseHistory"]);
  const entries = context.getExerciseHistory(current, exercise, workouts);
  assert.deepEqual(Array.from(entries, (entry) => entry.week), [3, 1]);
  assert.equal(entries[0].sets[0].number, 2);
  assert.equal(entries[0].sets[0].set.weight, "7.5E");
  assert.equal(JSON.stringify(workouts), snapshot);
  workouts[0].exercises[0].sets.push({ weight: "", reps: "", rpe: "", llpReps: "", myoReps: "" });
  const blankSnapshot = JSON.stringify(workouts);
  const withBlank = context.getExerciseHistory(current, exercise, workouts);
  const firstWeek = withBlank.find((entry) => entry.week === 1);
  assert.equal(firstWeek.sets.length, 2);
  assert.equal(firstWeek.sets[0].set.weight, "BW");
  for (const field of ["weight", "reps", "rpe", "llpReps", "myoReps"]) {
    assert.equal(firstWeek.sets[1].set[field], "x");
  }
  assert.equal(JSON.stringify(workouts), blankSnapshot);
  workouts[0].exercises[0].sets = [{ weight: "" }];
  assert.equal(context.getExerciseHistory(current, exercise, workouts).find((entry) => entry.week === 1).sets[0].set.weight, "x");
  assert.equal(context.getExerciseHistory(current, { planId: "other", name: "Other" }, workouts).length, 0);
});
test("display mode switches icons and accessibility state without changing the accent scheme", () => {
  const makeIcon = () => ({ toggleAttribute(name, enabled) { this[name] = enabled; } });
  const moon = makeIcon(), sun = makeIcon(), attributes = {};
  let timerRefreshes = 0;
  const button = {
    querySelector: (selector) => selector === ".mode-moon" ? moon : sun,
    setAttribute: (name, value) => { attributes[name] = value; },
  };
  const body = { dataset: { colorScheme: "lime" } }, root = { dataset: {} };
  const context = loadFunctions({
    document: { body, documentElement: root, getElementById: () => button },
    updateRestTimerDisplays() { timerRefreshes += 1; },
  }, ["applyDisplayMode"]);
  context.applyDisplayMode("light");
  assert.equal(timerRefreshes, 1);
  assert.equal(body.dataset.displayMode, "light");
  assert.equal(root.dataset.displayMode, "light");
  assert.equal(moon.hidden, true);
  assert.equal(sun.hidden, false);
  assert.equal(attributes["aria-pressed"], "true");
  assert.equal(attributes["aria-label"], "Light mode. Switch to dark mode");
  assert.equal(body.dataset.colorScheme, "lime");
  context.applyDisplayMode("dark");
  assert.equal(timerRefreshes, 2);
  assert.equal(moon.hidden, false);
  assert.equal(sun.hidden, true);
  assert.equal(attributes["aria-pressed"], "false");
  assert.equal(body.dataset.colorScheme, "lime");
  assert.throws(() => context.applyDisplayMode("invalid"), /Unknown display mode/);
  assert.equal(timerRefreshes, 2);
});
test("RPE uses a decimal text keypad and valid edits advance focus after keyboard blur", () => {
  const classes = new Set();
  const body = {};
  const document = { body, activeElement: body, createElement: () => input, getElementById: () => ({}) };
  const input = {
    classList: { add: (value) => classes.add(value) },
    dataset: {},
    setAttribute(name, value) { this[name] = value; },
  };
  const context = loadFunctions({
    document,
    findShadowSet: () => null,
  }, ["makeInput", "getFieldError", "findNextWorkoutInput", "focusNextWorkoutInput", "advanceWorkoutInputOnChange", "advanceWorkoutInputOnKeyboardNext"]);
  const rpeInput = context.makeInput(
    { id: "squat", name: "Squat", bailed: false },
    { id: "set-1", rpe: "8.5" },
    "rpe",
    1,
  );
  assert.equal(rpeInput.type, "text");
  assert.equal(rpeInput.inputMode, "decimal");
  assert.equal(rpeInput.enterKeyHint, "next");
  assert.equal(context.getFieldError("rpe", "8.5"), "");
  assert.match(context.getFieldError("rpe", "8.3"), /0.5 steps/);

  let focusCalls = 0;
  const next = {
    value: "", dataset: { field: "rpe" },
    focus(options) { focusCalls += 1; this.focusOptions = options; document.activeElement = this; },
  };
  const current = {
    value: "8", dataset: { field: "reps" },
    closest: () => current,
  };
  context.exerciseList = { querySelectorAll: () => [current, next] };
  context.workout = { status: "in-progress" };
  const event = {
    target: current, key: "Enter",
    preventDefault() { this.prevented = true; },
  };
  context.advanceWorkoutInputOnKeyboardNext(event);
  assert.equal(event.prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(next.focusOptions)), { preventScroll: true });
  context.advanceWorkoutInputOnChange(current);
  assert.equal(focusCalls, 1, "the blur fallback does not refocus after keyboard-driven progression");

  document.activeElement = { focus() {} };
  context.advanceWorkoutInputOnChange(current);
  assert.equal(focusCalls, 1, "the blur fallback does not steal focus from another control");

  document.activeElement = body;
  context.advanceWorkoutInputOnChange(current);
  assert.equal(focusCalls, 2, "the blur fallback advances when the keyboard action leaves focus on the body");
  assert.equal(document.activeElement, next);

  const invalidInput = { value: "1.5", dataset: { field: "reps" } };
  invalidInput.closest = () => invalidInput;
  const invalidEvent = {
    target: invalidInput, key: "Enter",
    preventDefault() { this.prevented = true; },
  };
  context.advanceWorkoutInputOnKeyboardNext(invalidEvent);
  assert.equal(invalidEvent.prevented, undefined);
  document.activeElement = next;
  context.advanceWorkoutInputOnChange(invalidInput);
  assert.equal(focusCalls, 2, "invalid values do not advance focus");
});
test("clearing technique counts disables them and clears MYO notes without affecting other values", () => {
  const context = loadFunctions({}, ["clearSetTechnique"]);
  const set = { llp: true, llpReps: "3", myo: true, myoReps: "2", myoNotes: ["5", "4"], myoNotesConfirmed: true, weight: "80" };
  context.clearSetTechnique(set, "llpReps");
  assert.equal(set.llp, false);
  assert.equal(set.llpReps, "");
  assert.equal(set.myoReps, "2");
  context.clearSetTechnique(set, "myoReps");
  assert.equal(set.myo, false);
  assert.equal(set.myoReps, "");
  assert.equal(set.myoNotes.length, 0);
  assert.equal(set.myoNotesConfirmed, false);
  assert.equal(set.weight, "80");
});
test("HTML nesting keeps the training interface inside the hidden app shell", () => {
  const html = fs.readFileSync("index.html", "utf8");
  const stack = [];
  const voidTags = new Set(["meta", "link", "input", "br", "hr", "img"]);
  const appSections = new Set(["workout-planner", "workout-layout", "session-notes-card", "backup-menu"]);
  let checked = 0;
  for (const match of html.matchAll(/<\/?([a-z][a-z0-9-]*)\b[^>]*>/gi)) {
    const [tag, name] = match;
    if (tag.startsWith("</")) {
      assert.equal(stack.pop()?.name, name, `Mismatched closing tag: ${tag}`);
    } else {
      const classes = (tag.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
      if (classes.some((value) => appSections.has(value))) {
        assert.ok(stack.some((item) => item.tag.includes('id="app-shell"')), tag);
        checked++;
      }
      if (!voidTags.has(name) && !tag.endsWith("/>")) stack.push({ name, tag });
    }
  }
  assert.equal(stack.length, 0);
  assert.equal(checked, 4);
  assert.match(html, /<div id="app-shell" hidden>/);
});

function loadFunctions(context, names) {
  const sandbox = vm.createContext(context);
  for (const name of names) {
    const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
    const end = source.indexOf("\n}\n", start) + 3;
    assert.ok(start >= 0 && end > start);
    vm.runInContext(source.slice(start, end), sandbox);
  }
  return sandbox;
}

test("rest timers use target lower bounds, require a valid committed set and persist wall-clock starts", () => {
  const firstSet = { id: "set-1", weight: "80", reps: "8", rpe: "8" };
  const lastSet = { id: "set-2", weight: "85", reps: "6", rpe: "9" };
  const exercise = {
    id: "bench", name: "Bench", sets: [firstSet, lastSet],
  };
  const workout = {
    id: "upper-1", title: "Upper day", week: 1, status: "in-progress",
    exercises: [exercise],
  };
  const context = loadFunctions({
    WORKOUT_TARGETS: {
      targets: {
        "1:upper:1": { rest: "3-5 min", rest_seconds: "180-300" },
      },
    },
    makeId: () => "generated",
  }, [
    "getFieldError", "findExerciseTarget", "getRestRangeMs", "getRestThresholdMs",
    "isRestTimerSetComplete", "completeExerciseRestTimer",
    "getExerciseRestElapsedMs", "getWorkoutElapsedMs", "normalizeWorkout",
  ]);

  assert.equal(context.getRestThresholdMs(workout, exercise), 180000);
  assert.deepEqual(JSON.parse(JSON.stringify(context.getRestRangeMs(workout, exercise))), {
    min: 180000, max: 300000,
  });
  assert.equal(context.isRestTimerSetComplete({ ...firstSet, rpe: "" }), false);
  assert.equal(context.isRestTimerSetComplete({ ...firstSet, weight: "X" }), false);
  assert.equal(context.completeExerciseRestTimer(workout, exercise, firstSet, 1000), true);
  assert.deepEqual(JSON.parse(JSON.stringify(exercise.restTimer)), {
    setId: "set-1", startedAt: 1000,
  });
  assert.equal(context.getExerciseRestElapsedMs(exercise, 5000), 4000);
  assert.equal(context.completeExerciseRestTimer(workout, exercise, firstSet, 9000), false);
  assert.equal(exercise.restTimer.startedAt, 1000);

  const restored = context.normalizeWorkout({
    ...workout,
    exercises: [{ ...exercise, restTimer: { setId: "set-1", startedAt: 1000 } }],
  });
  assert.equal(restored.exercises[0].restTimer.startedAt, 1000);
  const restoredAfterSetDeletion = context.normalizeWorkout({
    ...workout,
    exercises: [{ ...exercise, sets: [lastSet], restTimer: { setId: "set-1", startedAt: 1000 } }],
  });
  assert.equal(restoredAfterSetDeletion.exercises[0].restTimer, null);
  assert.equal(context.normalizeWorkout({ ...workout, timerStartedAt: null }).timerStartedAt, null);
  const missingWorkoutTimer = context.normalizeWorkout({
    ...workout, timerElapsedMs: 120000, timerStartedAt: undefined,
  });
  assert.equal(missingWorkoutTimer.timerStartedAt, null);
  assert.equal(context.getWorkoutElapsedMs(missingWorkoutTimer, 86401000), 120000);
  const invalidWorkoutTimer = context.normalizeWorkout({
    ...workout, timerElapsedMs: 120000, timerStartedAt: "1000",
  });
  assert.equal(invalidWorkoutTimer.timerStartedAt, null);
  assert.equal(context.normalizeWorkout({
    ...workout, status: "completed", timerStartedAt: 1000,
  }).timerStartedAt, null);
  assert.equal(context.normalizeWorkout({
    ...workout,
    exercises: [{ ...exercise, restTimer: { setId: "set-1", startedAt: "1000" } }],
  }).exercises[0].restTimer, null);
  const migratedMultipleTimers = context.normalizeWorkout({
    ...workout,
    exercises: [
      { ...exercise, id: "older", restTimer: { setId: "set-1", startedAt: 1000 } },
      { ...exercise, id: "newer", restTimer: { setId: "set-1", startedAt: 2000 } },
    ],
  });
  assert.equal(migratedMultipleTimers.exercises[0].restTimer, null);
  assert.equal(migratedMultipleTimers.exercises[1].restTimer.startedAt, 2000);

  assert.equal(context.completeExerciseRestTimer(workout, exercise, lastSet, 10000), true);
  assert.equal(exercise.restTimer, null);
});

test("rest timers are omitted when a target has no usable rest duration", () => {
  const exercise = { id: "bench", sets: [] };
  const workout = { title: "Upper", week: 1, exercises: [exercise] };
  const context = loadFunctions({
    WORKOUT_TARGETS: { targets: { "1:upper:1": { rest: "unknown" } } },
  }, ["findExerciseTarget", "getRestRangeMs", "getRestThresholdMs"]);
  assert.equal(context.getRestThresholdMs(workout, exercise), null);
  context.WORKOUT_TARGETS.targets["1:upper:1"].rest = "3-5 min";
  assert.equal(context.getRestThresholdMs(workout, exercise), 180000);
  context.WORKOUT_TARGETS.targets["1:upper:1"].rest = "";
  assert.equal(context.getRestThresholdMs(workout, exercise), null);
  context.WORKOUT_TARGETS.targets = {};
  assert.equal(context.getRestThresholdMs(workout, exercise), null);
});

test("sets without a usable target rest duration do not start rest timers", () => {
  const exercise = {
    id: "bench", sets: [
      { id: "set-1", weight: "80", reps: "8", rpe: "8" },
      { id: "set-2", weight: "", reps: "", rpe: "" },
    ],
  };
  const workout = { title: "Upper", week: 1, exercises: [exercise] };
  const context = loadFunctions({
    WORKOUT_TARGETS: { targets: { "1:upper:1": { rest: "" } } },
  }, [
    "getFieldError", "findExerciseTarget", "getRestRangeMs", "getRestThresholdMs",
    "isRestTimerSetComplete", "completeExerciseRestTimer",
  ]);
  assert.equal(context.completeExerciseRestTimer(workout, exercise, exercise.sets[0], 1000), false);
  assert.equal(exercise.restTimer, undefined);
});

test("only one exercise rest timer is active, and completing a final set clears it", () => {
  const first = {
    id: "first", sets: [
      { id: "first-set", weight: "80", reps: "8", rpe: "8" },
      { id: "first-next", weight: "", reps: "", rpe: "" },
    ],
  };
  const second = {
    id: "second", sets: [
      { id: "second-set", weight: "40", reps: "10", rpe: "7" },
      { id: "second-next", weight: "", reps: "", rpe: "" },
    ],
  };
  const last = {
    id: "last", sets: [
      { id: "last-set", weight: "20", reps: "12", rpe: "8" },
    ],
  };
  const workout = {
    title: "Upper", week: 1, exercises: [first, second, last],
  };
  const context = loadFunctions({
    WORKOUT_TARGETS: {
      targets: {
        "1:upper:1": { rest_seconds: "180-300" },
        "1:upper:2": { rest_seconds: "60-120" },
        "1:upper:3": { rest_seconds: "120-180" },
      },
    },
  }, [
    "getFieldError", "findExerciseTarget", "getRestRangeMs", "getRestThresholdMs",
    "isRestTimerSetComplete", "completeExerciseRestTimer",
  ]);
  assert.equal(context.completeExerciseRestTimer(workout, first, first.sets[0], 1000), true);
  assert.equal(context.completeExerciseRestTimer(workout, second, second.sets[0], 5000), true);
  assert.equal(first.restTimer, null);
  assert.equal(second.restTimer.startedAt, 5000);
  assert.equal(context.completeExerciseRestTimer(workout, last, last.sets[0], 9000), true);
  assert.equal(second.restTimer, null);
  assert.equal(last.restTimer, null);
});

test("rest timer is green within the target range and turns red after its maximum", () => {
  const classes = new Set();
  const display = {
    hidden: true, classList: {
      add(value) { classes.add(value); },
      remove(value) { classes.delete(value); },
      toggle(value, enabled) { enabled ? classes.add(value) : classes.delete(value); },
    },
    setAttribute(name, value) { this[name] = value; },
  };
  const exercise = {
    id: "bench", restTimer: { setId: "set-1", startedAt: 1000 }, sets: [{ id: "set-1" }],
  };
  const workout = {
    status: "in-progress", title: "Upper", week: 1, exercises: [exercise],
  };
  const context = loadFunctions({
    workout,
    WORKOUT_TARGETS: { targets: { "1:upper:1": { rest_seconds: "180-300" } } },
    document: { getElementById: () => display },
  }, [
    "formatWorkoutDuration", "findExerciseTarget", "getRestRangeMs",
    "getExerciseRestElapsedMs", "updateExerciseRestTimerDisplay",
  ]);
  context.updateExerciseRestTimerDisplay(exercise, 180999);
  assert.equal(display.hidden, false);
  assert.equal(display.textContent, "02:59");
  assert.equal(classes.has("is-ready"), false);
  context.updateExerciseRestTimerDisplay(exercise, 181000);
  assert.equal(display.textContent, "03:00");
  assert.equal(classes.has("is-ready"), true);
  assert.equal(display["aria-label"], "Rest elapsed 03:00; target rest reached");
  context.updateExerciseRestTimerDisplay(exercise, 301000);
  assert.equal(display.textContent, "05:00");
  assert.equal(classes.has("is-ready"), true);
  assert.equal(display["aria-label"], "Rest elapsed 05:00; target rest reached");
  context.updateExerciseRestTimerDisplay(exercise, 302000);
  assert.equal(display.textContent, "05:01");
  assert.equal(classes.has("is-ready"), false);
  assert.equal(display["aria-label"], "Rest elapsed 05:01; target rest exceeded");
  exercise.sets = [];
  context.updateExerciseRestTimerDisplay(exercise, 303000);
  assert.equal(exercise.restTimer, null);
  assert.equal(display.hidden, true);
  assert.equal(classes.has("is-ready"), false);
});

test("deleting the set that started a rest timer clears that timer only", () => {
  const context = loadFunctions({}, ["clearExerciseRestTimerForDeletedSet"]);
  const exercise = { restTimer: { setId: "set-1", startedAt: 1000 } };
  assert.equal(context.clearExerciseRestTimerForDeletedSet(exercise, "other-set"), false);
  assert.deepEqual(exercise.restTimer, { setId: "set-1", startedAt: 1000 });
  assert.equal(context.clearExerciseRestTimerForDeletedSet(exercise, "set-1"), true);
  assert.equal(exercise.restTimer, null);
});

test("clearing all logged values from the set that started a rest timer stops that timer", () => {
  const context = loadFunctions({}, ["clearExerciseRestTimerForIncompleteSet"]);
  const set = { id: "set-1", weight: "80", reps: "8", rpe: "8" };
  const exercise = { restTimer: { setId: "set-1", startedAt: 1000 } };
  assert.equal(context.clearExerciseRestTimerForIncompleteSet(exercise, set), false);
  assert.deepEqual(exercise.restTimer, { setId: "set-1", startedAt: 1000 });

  set.reps = "";
  assert.equal(context.clearExerciseRestTimerForIncompleteSet(exercise, set), false);
  assert.deepEqual(exercise.restTimer, { setId: "set-1", startedAt: 1000 });

  set.weight = "";
  assert.equal(context.clearExerciseRestTimerForIncompleteSet(exercise, set), false);
  assert.deepEqual(exercise.restTimer, { setId: "set-1", startedAt: 1000 });

  set.rpe = "";
  assert.equal(context.clearExerciseRestTimerForIncompleteSet(exercise, set), true);
  assert.equal(exercise.restTimer, null);

  exercise.restTimer = { setId: "other-set", startedAt: 2000 };
  set.weight = "80";
  assert.equal(context.clearExerciseRestTimerForIncompleteSet(exercise, set), false);
  assert.deepEqual(exercise.restTimer, { setId: "other-set", startedAt: 2000 });
});

test("saved shadow links stay invisible until activated in this app session", () => {
  const set = { weight: "80", reps: "8", rpe: "8" };
  const exercise = { planId: "bench", name: "Bench", sets: [set] };
  const previous = { id: "previous", week: 1, templateId: "upper",
    sessionNotes: ["Prior note"], exercises: [exercise] };
  const current = { id: "current", week: 2, templateId: "upper",
    shadowWorkoutId: previous.id, sessionNotes: [""], exercises: [exercise] };
  const context = loadFunctions({
    workout: current, workouts: [previous, current], activeShadowWorkouts: new Set(),
    sessionNoteInputs: [{}],
  }, ["hasActiveShadow", "findMatchingExercise", "findShadowSet", "renderSessionNotes", "getSetProgress"]);
  assert.equal(context.hasActiveShadow(), false);
  assert.equal(context.findShadowSet(exercise, set), null);
  assert.equal(context.getSetProgress(exercise, set), null);
  context.renderSessionNotes();
  assert.equal(context.sessionNoteInputs[0].placeholder, "");
  context.activeShadowWorkouts.add(current.id);
  assert.equal(context.findShadowSet(exercise, set), set);
  context.renderSessionNotes();
  assert.equal(context.sessionNoteInputs[0].placeholder, "Prior note");
  context.activeShadowWorkouts.clear();
  assert.equal(context.findShadowSet(exercise, set), null);
  assert.equal(current.shadowWorkoutId, previous.id);
});

test("set shadows use current set positions without changing either workout's structure", () => {
  const sourceExercise = { planId: "bench", name: "Incline bench", sets: [
    { planId: "s1", weight: "60", reps: "10", rpe: "8" },
    { planId: "s2", weight: "60", reps: "9", rpe: "9" },
    { planId: "s3", weight: "60", reps: "8", rpe: "10", myo: true, myoReps: "2", myoNotes: ["8", "6"] },
  ] };
  const exercise = { planId: "bench", name: "Incline bench", sets: [
    { planId: "s1", weight: "65" }, { planId: "s2", weight: "" },
  ] };
  const previous = { id: "week5", exercises: [sourceExercise] };
  const current = { id: "week6", shadowWorkoutId: previous.id, exercises: [exercise] };
  const context = loadFunctions({ workout: current, workouts: [previous, current],
    activeShadowWorkouts: new Set([current.id]),
  }, ["hasActiveShadow", "findMatchingExercise", "findShadowSet"]);
  const snapshot = JSON.stringify([previous, current]);
  assert.equal(context.findShadowSet(exercise, exercise.sets[0]), sourceExercise.sets[0]);
  assert.equal(context.findShadowSet(exercise, exercise.sets[1]), sourceExercise.sets[1]);
  assert.equal(JSON.stringify([previous, current]), snapshot);
  assert.equal(exercise.sets.length, 2);
  const added = { planId: "new-third", weight: "" };
  exercise.sets.push(added);
  assert.equal(context.findShadowSet(exercise, added), sourceExercise.sets[2]);
  exercise.sets.pop();
  const replacement = { planId: "replacement-third", weight: "" };
  exercise.sets.push(replacement);
  assert.equal(context.findShadowSet(exercise, replacement), sourceExercise.sets[2]);
  const extra = { planId: "fourth" };
  exercise.sets.push(extra);
  assert.equal(context.findShadowSet(exercise, extra), null);
  exercise.sets.splice(1, 1);
  assert.equal(context.findShadowSet(exercise, replacement), sourceExercise.sets[1]);
  exercise.planId = "different-week-id";
  assert.equal(context.findShadowSet(exercise, replacement), sourceExercise.sets[1]);
  current.shadowWorkoutId = null;
  assert.equal(context.findShadowSet(exercise, replacement), null);
  assert.doesNotMatch(source, /restoreMissingShadowSets/);
});

test("session notes shadow the selected source without copying or overwriting local notes", () => {
  const original = { id: "week-2", sessionNotes: ["Keep shoulders down", "Good energy"] };
  const current = { id: "week-3", shadowWorkoutId: original.id, sessionNotes: ["", "My own note"] };
  const inputs = [{}, {}];
  const context = loadFunctions({
    workouts: [original, current], workout: current, sessionNoteInputs: inputs,
    activeShadowWorkouts: new Set([current.id]),
  }, ["hasActiveShadow", "renderSessionNotes"]);
  context.renderSessionNotes();
  assert.equal(inputs[0].value, "");
  assert.equal(inputs[0].placeholder, original.sessionNotes[0]);
  assert.equal(inputs[1].value, "My own note");
  assert.equal(inputs[1].placeholder, original.sessionNotes[1]);
  assert.deepEqual(current.sessionNotes, ["", "My own note"]);
  current.sessionNotes[1] = "";
  context.renderSessionNotes();
  assert.equal(inputs[1].placeholder, "Good energy");
  current.shadowWorkoutId = null;
  context.renderSessionNotes();
  assert.equal(inputs[0].placeholder, "");
  assert.equal(inputs[1].title, "");
  assert.deepEqual(original.sessionNotes, ["Keep shoulders down", "Good energy"]);
  context.workout = null;
  context.renderSessionNotes();
  assert.equal(inputs[0].value, "");
});

test("progress comparisons prioritize weight, then reps, then lower RPE and require valid data", () => {
  const context = loadFunctions({}, ["getFieldError", "parsePerformanceValue", "compareSetPerformance"]);
  const baseline = { weight: "80", reps: "10", rpe: "9" };
  for (const [changes, symbol] of [
    [{ weight: "85", reps: "8", rpe: "10" }, ">"],
    [{ weight: "75", reps: "12", rpe: "8" }, "<"],
    [{ reps: "11", rpe: "10" }, ">"],
    [{ reps: "9", rpe: "8" }, "<"],
    [{ rpe: "8.5" }, ">"], [{ rpe: "9.5" }, "<"], [{}, "="],
  ]) assert.equal(context.compareSetPerformance({ ...baseline, ...changes }, baseline), symbol);
  for (const changes of [
    { weight: "" }, { weight: "X" }, { weight: "bodyweight" }, { weight: "-1" },
    { reps: "0" }, { reps: "1.5" }, { rpe: "" }, { rpe: "11" }, { rpe: "9.2" },
  ]) {
    assert.equal(context.compareSetPerformance({ ...baseline, ...changes }, baseline), null);
    assert.equal(context.compareSetPerformance(baseline, { ...baseline, ...changes }), null);
  }
  assert.equal(context.compareSetPerformance(baseline, null), null);
});

test("numeric weight ranks above BAR above BW, retaining each notation and recorded text", () => {
  const context = loadFunctions({}, ["getFieldError", "parsePerformanceValue", "compareSetPerformance"]);
  const makeSet = (weight) => ({ weight, reps: "10", rpe: "9" });
  for (const [current, previous, symbol] of [
    ["5", "BW", ">"], ["bw", "5", "<"], [" B W ", "0", "<"],
    ["7.5E", "5e", ">"], ["7.5 e", "10 E", "<"], ["7.5e", "7.5", "="],
    ["BW", "bw", "="], ["0E", "BW", ">"],
    ["BAR", "BW", ">"], ["bw", "bar", "<"], ["5", "BAR", ">"],
    ["bar", "5", "<"], [" BAR ", "bar", "="], ["0", "BAR", ">"],
    ["7.5E", "bar", ">"],
  ]) {
    const currentSet = makeSet(current), previousSet = makeSet(previous);
    assert.equal(context.compareSetPerformance(currentSet, previousSet), symbol);
    assert.equal(currentSet.weight, current);
    assert.equal(previousSet.weight, previous);
  }
  for (const value of ["E", "-5E", "7.5EE", "7.5kg", "BWE", "Infinity"]) {
    assert.equal(context.parsePerformanceValue("weight", value), null);
  }
  assert.equal(context.parsePerformanceValue("reps", "10E"), null);
  assert.equal(context.parsePerformanceValue("rpe", "BW"), null);
  assert.equal(context.compareSetPerformance({ ...makeSet("BAR"), reps: "11" }, makeSet("bar")), ">");
  assert.equal(context.compareSetPerformance({ ...makeSet("BW"), rpe: "8" }, makeSet("bw")), ">");
});

test("shadow progress compares the source's own shadow or previous week, not the current logs", () => {
  const makeWorkout = (id, week, reps) => ({
    id, week, templateId: "upper",
    exercises: [{ planId: "bench", name: "Bench", sets: [{ weight: "80", reps, rpe: "9" }] }],
  });
  const week1 = makeWorkout("w1", 1, "12");
  const week2 = makeWorkout("w2", 2, "10");
  const week3 = makeWorkout("w3", 3, "11");
  const week4 = makeWorkout("w4", 4, "1");
  week4.shadowWorkoutId = "w3";
  const context = loadFunctions({ workout: week4, workouts: [week1, week2, week3, week4],
    activeShadowWorkouts: new Set([week4.id]) },
    ["hasActiveShadow", "getFieldError", "parsePerformanceValue", "findMatchingExercise", "compareSetPerformance", "getSetProgress"]);
  const exercise = week4.exercises[0], set = exercise.sets[0];
  assert.equal(context.getSetProgress(exercise, set).symbol, ">");
  assert.equal(context.getSetProgress(exercise, set).previousWeek, 2);
  week3.shadowWorkoutId = "w1";
  assert.equal(context.getSetProgress(exercise, set).symbol, "<");
  assert.equal(context.getSetProgress(exercise, set).previousWeek, 1);
  week1.exercises[0].sets[0].rpe = "";
  assert.equal(context.getSetProgress(exercise, set), null);
  week3.shadowWorkoutId = null;
  week2.exercises[0].bailed = true;
  assert.equal(context.getSetProgress(exercise, set), null);
  week2.exercises[0].bailed = false;
  exercise.sets.push({ weight: "", reps: "", rpe: "" });
  assert.equal(context.getSetProgress(exercise, exercise.sets[1]), null);
  week4.shadowWorkoutId = null;
  assert.equal(context.getSetProgress(exercise, set), null);
  week4.shadowWorkoutId = "w3";
  week4.status = "in-progress";
  set.reps = "12";
  assert.equal(context.getSetProgress(exercise, set).symbol, ">");
  assert.equal(context.getSetProgress(exercise, set).sourceWeek, 3);
  week4.status = "completed";
  assert.equal(context.getSetProgress(exercise, set), null);
  set.reps = "11";
  assert.equal(context.getSetProgress(exercise, set), null);
  set.reps = "";
  assert.equal(context.getSetProgress(exercise, set), null);
  week4.shadowWorkoutId = null;
  assert.equal(context.getSetProgress(exercise, set), null);
  week4.shadowWorkoutId = "w3";
  week4.status = "in-progress";
  assert.equal(context.getSetProgress(exercise, set).sourceWeek, 3);
  context.workout = week1;
  assert.equal(context.getSetProgress(week1.exercises[0], week1.exercises[0].sets[0]), null);
});

test("shadow picker fully preselects the previous week and allows another week", () => {
  const select = { options: [], replaceChildren() { this.options = []; }, append(option) { this.options.push(option); } };
  const submit = {};
  const current = { id: "w7", week: 7, templateId: "upper" };
  const context = loadFunctions({
    workout: current,
    activeShadowWorkouts: new Set(),
    workouts: [current, { id: "w5", week: 5, templateId: "upper" }, { id: "w6", week: 6, templateId: "upper" }],
    document: { createElement: () => ({}) }, shadowWeekSelect: select,
    shadowForm: { querySelector: () => submit }, clearShadowButton: {},
  }, ["hasActiveShadow", "getShadowSources", "renderShadowWeekOptions"]);
  context.renderShadowWeekOptions();
  assert.equal(select.value, "6");
  assert.equal(select.options.find((option) => option.selected).value, "6");
  assert.equal(select.options.find((option) => option.defaultSelected).value, "6");
  assert.equal(submit.disabled, false);
  select.value = "5";
  assert.equal(select.value, "5");
  current.week = 8;
  context.renderShadowWeekOptions();
  assert.equal(select.value, "5");
  context.workouts = [current];
  context.renderShadowWeekOptions();
  assert.equal(select.disabled, true);
  assert.equal(submit.disabled, true);
});

test("completed workout durations remain frozen even with a stale running timestamp", () => {
  const context = loadFunctions({}, ["getWorkoutElapsedMs"]);
  assert.equal(context.getWorkoutElapsedMs({
    status: "completed", timerElapsedMs: 60000, timerStartedAt: 100,
  }, 90000000), 60000);
  assert.equal(context.getWorkoutElapsedMs({
    status: "in-progress", timerElapsedMs: 60000, timerStartedAt: 100,
  }, 1100), 61000);
});

test("finish persists a retry record; reopening merges it without losing other cloud workouts", () => {
  const storage = new Map();
  const finished = {
    id: "a", status: "in-progress", timerElapsedMs: 10, timerStartedAt: 100,
    shadowWorkoutId: "prior", exercises: [{ restTimer: { setId: "set-1", startedAt: 100 } }],
  };
  const context = loadFunctions({
    PROFILE_STORAGE_PREFIX: "profile.",
    selectedProfile: "sean", storageKey: "profile.sean", workouts: [finished],
    workout: finished, selectedWorkoutId: "a", selectedWeek: 1, selectedSeason: 1,
    activeShadowWorkouts: new Set(["a"]),
    cloudEnabled: true, supabaseClient: {}, cloudSaveTimer: null,
    pendingStructuralUndo: null, updateUndoButton() {},
    localStorage: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
    },
    setNoticeHidden() {}, updateBailMeterFromCloud() {}, showNotice(message) { throw new Error(message); },
    scheduleCloudSave() {}, saveCloudState() {}, render() {},
    finishWorkoutDialog: { close() {} },
    document: { getElementById: () => ({}) },
    window: { clearTimeout() {} },
    Date: { now: () => 1100 },
  }, ["getWorkoutElapsedMs", "readPendingCompletions", "mergePendingCompletions",
    "serializeWorkoutState", "saveWorkout", "finishWorkout"]);
  context.finishWorkout();
  assert.equal(finished.status, "completed");
  assert.equal(context.activeShadowWorkouts.has("a"), false);
  assert.equal(finished.shadowWorkoutId, "prior");
  assert.equal(finished.timerStartedAt, null);
  assert.equal(finished.timerElapsedMs, 1010);
  assert.equal(finished.exercises[0].restTimer, null);
  const cloud = { workouts: [{ id: "a", status: "in-progress" }, { id: "b", title: "Other device" }] };
  const merged = context.mergePendingCompletions("sean", cloud);
  assert.equal(merged.workouts[0].status, "completed");
  assert.equal(merged.workouts[1].title, "Other device");
  finished.status = "in-progress";
  context.saveWorkout();
  assert.equal(context.mergePendingCompletions("sean", cloud).workouts[0].status, "in-progress");
});

test("cloud save acknowledges only the exact pending snapshot, preserving edits made in flight", async () => {
  const storage = new Map();
  const workout = { id: "a", status: "completed", timerStartedAt: null };
  storage.set("profile.sean.pending-completions", JSON.stringify({ a: workout }));
  let resolveWrite;
  const context = loadFunctions({
    PROFILE_STORAGE_PREFIX: "profile.", selectedProfile: "sean",
    workouts: [workout], selectedWorkoutId: "a", selectedWeek: 1, selectedSeason: 1,
    cloudSaveInFlight: false, cloudSaveQueued: false, pendingCloudState: null,
    cloudEnabled: true, supabaseClient: {}, storageModeLabel: {},
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    writeCloudState: () => new Promise((resolve) => { resolveWrite = resolve; }),
    applyPendingCloudState() {}, rememberCloudBase() {},
    scheduleCloudSave() {}, showNotice() {}, console,
  }, ["serializeWorkoutState", "stableSerialize", "readPendingCompletions", "saveCloudState"]);
  const saving = context.saveCloudState();
  workout.title = "Edited while syncing";
  storage.set("profile.sean.pending-completions", JSON.stringify({ a: workout }));
  resolveWrite();
  await saving;
  assert.equal(JSON.parse(storage.get("profile.sean.pending-completions")).a.title, workout.title);
  const retry = context.saveCloudState();
  resolveWrite();
  await retry;
  assert.deepEqual(JSON.parse(storage.get("profile.sean.pending-completions")), {});
});

test("deferred cloud updates merge independent workout edits and keep local conflicts", () => {
  const base = {
    selectedWorkoutId: "a", selectedWeek: 1,
    workouts: [{ id: "a", title: "A" }, { id: "b", title: "B" }],
  };
  let local = {
    selectedWorkoutId: "a", selectedWeek: 1,
    workouts: [{ id: "a", title: "Local A" }, { id: "b", title: "B" }],
  };
  const remote = {
    selectedWorkoutId: "a", selectedWeek: 1,
    workouts: [{ id: "a", title: "Remote A" }, { id: "b", title: "Remote B" }],
  };
  let applied = null;
  let scheduled = 0;
  const context = loadFunctions({
    selectedProfile: "sean", cloudBaseProfile: "sean", cloudBaseState: base,
    pendingCloudState: null, pendingCloudBaseState: null, cloudSaveSnapshot: null,
    cloudSaveTimer: null, cloudSaveInFlight: true, myoNotesDialog: { open: false },
    document: { activeElement: {} },
    HTMLInputElement: class {}, HTMLTextAreaElement: class {}, HTMLSelectElement: class {},
    serializeWorkoutState: () => local,
    applyCloudState: (state) => { applied = state; local = state; return true; },
    scheduleCloudSave() { scheduled += 1; },
  }, [
    "stableSerialize", "rememberCloudBase", "mergeConcurrentCloudState",
    "mergeCloudValue", "queueIncomingCloudState", "applyPendingCloudState",
  ]);
  context.queueIncomingCloudState(remote);
  assert.equal(context.pendingCloudState, remote);
  context.cloudSaveSnapshot = context.stableSerialize(local);
  context.queueIncomingCloudState(local);
  assert.equal(context.pendingCloudState, remote);
  context.cloudSaveInFlight = false;
  context.applyPendingCloudState();
  assert.deepEqual(JSON.parse(JSON.stringify(applied.workouts)), [
    { id: "a", title: "Local A" }, { id: "b", title: "Remote B" },
  ]);
  assert.equal(scheduled, 1);
  const setBase = {
    workouts: [{ id: "a", exercises: [{ id: "e", sets: [{ id: "s", weight: "10", reps: "8" }] }] }],
  };
  const setLocal = JSON.parse(JSON.stringify(setBase));
  const setRemote = JSON.parse(JSON.stringify(setBase));
  setLocal.workouts[0].exercises[0].sets[0].weight = "12";
  setRemote.workouts[0].exercises[0].sets[0].reps = "10";
  const mergedSet = context.mergeConcurrentCloudState(setBase, setLocal, setRemote);
  assert.deepEqual(JSON.parse(JSON.stringify(mergedSet.workouts[0].exercises[0].sets[0])), {
    id: "s", weight: "12", reps: "10",
  });
});

test("exercise substitutions propagate only forward and survive template reload syncing", () => {
  let id = 0;
  const context = loadFunctions({
    mirroringEnabled: true,
    makeId: () => `generated-${++id}`,
    createWorkout() { throw new Error("All weeks already exist"); },
  }, ["syncWorkoutPlan", "propagateExerciseName", "prepareWorkoutTemplates"]);
  const weeks = Array.from({ length: 12 }, (_, index) => ({
    id: `week-${index + 1}`, templateId: "upper", templateStartWeek: 1,
    week: index + 1, title: "Upper day", planCustomized: false,
    exercises: [
      { id: `bench-${index}`, planId: "bench", name: "45 incline bench",
        sets: [{ id: `set-${index}`, planId: "set", weight: "40", reps: "10" }] },
      { id: `row-${index}`, planId: "row", name: "Row", sets: [] },
    ],
  }));
  const other = { templateId: "lower", week: 5,
    exercises: [{ planId: "bench", name: "Unrelated" }] };
  weeks[3].exercises[0].name = "DB flye";
  context.syncWorkoutPlan(weeks[3], weeks, false);
  context.propagateExerciseName(weeks[3], weeks[3].exercises[0], [...weeks, other]);
  context.prepareWorkoutTemplates(weeks);
  for (const peer of weeks) {
    assert.equal(peer.exercises[0].name, peer.week < 4 ? "45 incline bench" : "DB flye");
    assert.equal(peer.exercises[0].sets[0].weight, "40");
    assert.equal(peer.exercises[1].name, "Row");
  }
  assert.equal(other.exercises[0].name, "Unrelated");
  weeks[5].exercises[0].name = "Cable flye";
  context.propagateExerciseName(weeks[5], weeks[5].exercises[0], weeks);
  assert.equal(weeks[4].exercises[0].name, "DB flye");
  assert.equal(weeks[11].exercises[0].name, "Cable flye");
});

test("later-week structural edits preserve matching logs and leave earlier weeks unchanged", () => {
  let id = 0;
  const context = loadFunctions({ makeId: () => `new-${++id}` }, ["syncWorkoutPlan"]);
  const makeWeek = (week) => ({
    week, templateStartWeek: 1, templateId: "upper", title: "Upper", exercises: [
      { planId: "bench", name: "Bench", sets: [
        { id: `a-${week}`, planId: "a", weight: "20" },
        { id: `b-${week}`, planId: "b", weight: "30" },
      ] },
      { planId: "row", name: "Row", sets: [] },
    ],
  });
  const earlier = makeWeek(2);
  const current = makeWeek(3);
  const later = makeWeek(4);
  const originalEarlier = JSON.stringify(earlier);
  current.exercises.pop();
  current.exercises[0].sets.shift();
  current.exercises[0].sets.push({ planId: "c", weight: "99" });
  current.exercises.push({ planId: "flye", name: "Flye", sets: [{ planId: "d", weight: "80" }] });
  context.syncWorkoutPlan(current, [earlier, current, later], false);
  assert.equal(JSON.stringify(earlier), originalEarlier);
  assert.deepEqual(later.exercises.map((item) => item.planId), ["bench", "flye"]);
  assert.equal(later.exercises[0].sets[0].id, "b-4");
  assert.equal(later.exercises[0].sets[0].weight, "30");
  assert.equal(later.exercises[0].sets[1].weight, "");
  assert.equal(later.exercises[1].sets[0].weight, "");
  assert.equal(later.planCustomized, true);
});

test("template end week prevents deleted future workout days from returning", () => {
  let id = 0;
  const context = loadFunctions({
    makeId: () => `new-${++id}`,
    createWorkout: (title, templateId, templateStartWeek) => ({ title, templateId, templateStartWeek }),
  }, ["syncWorkoutPlan", "prepareWorkoutTemplates"]);
  const weeks = [1, 2].map((week) => ({
    week, title: "Upper", templateId: "upper", templateEndWeek: 2, exercises: [],
  }));
  context.prepareWorkoutTemplates(weeks);
  assert.equal(weeks.length, 2);
});

test("backup round-trip preserves all profile values and rejects wrong users and malformed files", () => {
  const context = loadFunctions({}, ["createProfileBackup", "parseProfileBackup"]);
  const state = { selectedWorkoutId: "workout-1", selectedWeek: 6, selectedSeason: 2, workouts: [{
    id: "workout-1", season: 2, templateId: "upper", title: "Upper", week: 6,
    status: "completed", timerElapsedMs: 123000, timerStartedAt: null,
    templateEndWeek: 12, sessionNotes: ["Good session", ""], exercises: [{
      id: "exercise-1", planId: "bench", name: "Bench", sets: [{
        id: "set-1", planId: "set-plan", weight: "42.5", reps: "10", rpe: "8.5",
        llp: true, llpReps: "3", myo: true, myoReps: "2", myoNotes: ["5", "4"],
        myoNotesConfirmed: true,
      }],
    }],
  }] };
  const backup = context.createProfileBackup("sean", state, new Date("2026-11-01T13:00:00Z"));
  const text = JSON.stringify(backup);
  assert.deepEqual(JSON.parse(JSON.stringify(context.parseProfileBackup(text, "sean").state)), state);
  state.workouts[0].title = "Changed after download";
  assert.equal(backup.state.workouts[0].title, "Upper");
  assert.throws(() => context.parseProfileBackup(text, "kick"), /different user/);
  assert.throws(() => context.parseProfileBackup("{}", "sean"), /backup file/);
  backup.state.selectedSeason = 3;
  assert.throws(() => context.parseProfileBackup(JSON.stringify(backup), "sean"), /invalid selected season/);
  backup.state.selectedSeason = 2;
  backup.state.workouts[0].exercises[0].sets[0].myoNotes = "invalid";
  assert.throws(() => context.parseProfileBackup(JSON.stringify(backup), "sean"), /invalid set/);
  assert.deepEqual(JSON.parse(JSON.stringify(context.parseProfileBackup(JSON.stringify(
    context.createProfileBackup("sean", { workouts: [], selectedWorkoutId: null, selectedWeek: 1 }),
  ), "sean").state.workouts)), []);
});

test("refresh reloads cloud data, retains selection, and does not replace concurrent edits", async () => {
  let handler;
  let resolveRead;
  let applied;
  const attributes = {};
  const button = {
    addEventListener: (_, callback) => { handler = callback; },
    setAttribute: (key, value) => { attributes[key] = value; },
    removeAttribute: (key) => { delete attributes[key]; },
  };
  const state = { workouts: [{ id: "a", season: 2, exercises: [] }], selectedWorkoutId: "a", selectedWeek: 6, selectedSeason: 2 };
  const notices = [];
  const feedback = {};
  const context = loadFunctions({
    selectedProfile: "sean", selectedWorkoutId: "a", selectedWeek: 6, selectedSeason: 2,
    cloudEnabled: true, cloudSignedIn: true,
    cloudSaveTimer: null, cloudSaveInFlight: false, cloudSaveQueued: false,
    pendingCloudState: null, workouts: state.workouts,
    document: { getElementById: (id) => id === "refresh-workout-button" ? button : id === "refresh-feedback" ? feedback : {} },
    window: { scrollX: 0, scrollY: 400, scrollTo() {}, setTimeout() { return 1; }, clearTimeout() {} },
    showNotice: (message) => notices.push(message), console,
    rememberCloudBase() {},
    supabaseClient: { from: () => ({ select: () => ({ eq: () => ({
      single: () => new Promise((resolve) => { resolveRead = resolve; }),
    }) }) }) },
    applyCloudState: (value) => { applied = value; return true; },
  }, ["serializeWorkoutState", "stableSerialize"]);
  const start = source.indexOf('const refreshWorkoutButton =');
  const end = source.indexOf('\nfunction queueIncomingCloudState', start);
  vm.runInContext(source.slice(start, end), context);
  const refreshing = handler();
  assert.equal(attributes["aria-busy"], "true");
  assert.equal(feedback.textContent, "Refreshing...");
  resolveRead({ data: { state: { ...state, selectedWeek: 1 } } });
  await refreshing;
  assert.equal(applied.selectedWeek, 6);
  assert.equal(applied.selectedSeason, 2);
  assert.equal(feedback.textContent, "Refreshed");
  assert.equal(applied.selectedWorkoutId, "a");
  applied = null;
  const concurrent = handler();
  state.workouts[0].title = "New edit";
  resolveRead({ data: { state } });
  await concurrent;
  assert.equal(applied, null);
  assert.match(notices.pop(), /edits were kept/);
  const failed = handler();
  resolveRead({ error: new Error("Offline") });
  await failed;
  assert.equal(applied, null);
  assert.match(notices.pop(), /Your current data was kept/);
  assert.equal(feedback.textContent, "Refresh failed");
  assert.equal(button.disabled, false);
  assert.equal(attributes["aria-busy"], undefined);
});

test("targets follow week, day and current position, including replacement exercises", () => {
  const dataContext = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync("workout-targets.js", "utf8"), dataContext);
  const data = dataContext.window.WORKOUT_TARGETS;
  assert.equal(Object.keys(data.targets).length, 408);
  for (const plan of seasonTwoProgram.workouts) {
    const day = plan.title.toLowerCase().replace(/\s+day$/, "").replace(/^leg$/, "legs");
    plan.exercises.forEach((exercise, index) => {
      const target = data.targets[`${plan.week}:${day}:${index + 1}`];
      assert.ok(target, `Missing target for ${plan.week}:${day}:${index + 1}`);
      const targetSets = Number(/^\s*(\d+)/.exec(target.working_sets)?.[1]);
      assert.equal(exercise.sets, targetSets, `${plan.week} ${plan.title}: ${exercise.name}`);
    });
  }
  const context = loadFunctions({ WORKOUT_TARGETS: data }, ["findExerciseTarget"]);
  for (const [key, expected] of Object.entries(data.targets)) {
      const [week, day, order] = key.split(":");
      const exercises = Array.from({ length: Number(order) }, () => ({ name: "Renamed exercise" }));
      const workout = { week: Number(week), title: `${day === "legs" ? "Leg" : day} day`, exercises };
      const target = context.findExerciseTarget(workout, exercises[Number(order) - 1]);
      assert.ok(target);
      assert.equal(target, expected);
      for (const field of ["working_sets", "rep_range", "early_sets_rpe", "last_set_rpe", "last_set_intensity_technique", "rest", "rest_seconds"]) {
        assert.equal(typeof target[field], "string");
        assert.notEqual(target[field], "");
      }
  }
  const workout = { week: 6, title: "Upper day", exercises: Array.from({ length: 7 }, () => ({})) };
  workout.exercises.pop();
  const replacement = { name: "Something completely different", planId: "new-id" };
  workout.exercises.push(replacement);
  assert.equal(context.findExerciseTarget(workout, replacement), data.targets["6:upper:7"]);
  workout.exercises.shift();
  assert.equal(context.findExerciseTarget(workout, replacement), data.targets["6:upper:6"]);
  workout.exercises.push({});
  workout.exercises.push({});
  assert.equal(context.findExerciseTarget(workout, workout.exercises[7]), null);
  assert.equal(context.findExerciseTarget({ ...workout, title: "Unknown day" }, replacement), null);
});

test("prescribed substitutions match the Season 2 plan in both program blocks", () => {
  const context = loadFunctions({ WORKOUT_SUBSTITUTIONS: workoutSubstitutions }, ["findExerciseSubstitutions"]);
  for (const plan of seasonTwoProgram.workouts) {
    const workout = { ...plan, season: 2 };
    for (const [index, exercise] of workout.exercises.entries()) {
      const substitutions = context.findExerciseSubstitutions(workout, exercise);
      assert.ok(substitutions, `Missing substitutions for Week ${plan.week} ${plan.title}, exercise ${index + 1}`);
      assert.equal(substitutions.options.length, 2);
      assert.ok(substitutions.options.every((option) => typeof option === "string"));
    }
  }
  const foundation = { season: 2, week: 1, title: "Upper day", exercises: [{ name: "45° Incline Barbell Press" }] };
  const ramping = { season: 2, week: 6, title: "Upper day", exercises: [{ name: "45° Incline DB Press" }] };
  assert.deepEqual(JSON.parse(JSON.stringify(context.findExerciseSubstitutions(foundation, foundation.exercises[0]).options)), [
    "45° Incline DB Press", "45° Incline Machine Press",
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(context.findExerciseSubstitutions(ramping, ramping.exercises[0]).options)), [
    "45° Incline Barbell Press", "45° Incline Machine Press",
  ]);
  assert.equal(context.findExerciseSubstitutions({ ...foundation, season: 1 }, foundation.exercises[0]), null);
  assert.equal(context.findExerciseSubstitutions({ ...foundation, week: 13 }, foundation.exercises[0]), null);
  assert.equal(context.findExerciseSubstitutions({ ...foundation, title: "Cardio day" }, foundation.exercises[0]), null);
  const renamed = { name: "Custom exercise" };
  assert.equal(context.findExerciseSubstitutions({ ...foundation, exercises: [renamed] }, renamed), null);
});

test("prescribed exercise notes match each Season 2 plan day and block", () => {
  const context = loadFunctions({ WORKOUT_NOTES: workoutNotes }, ["findExerciseNote"]);
  for (const plan of seasonTwoProgram.workouts) {
    const workout = { ...plan, season: 2 };
    for (const [index, exercise] of workout.exercises.entries()) {
      const note = context.findExerciseNote(workout, exercise);
      assert.equal(typeof note, "string", `Missing note for Week ${plan.week} ${plan.title}, exercise ${index + 1}`);
      assert.ok(note.length > 0);
    }
  }
  const foundation = { season: 2, week: 1, title: "Upper day", exercises: [{ name: "45° Incline Barbell Press" }] };
  const ramping = { season: 2, week: 6, title: "Upper day", exercises: [{ name: "45° Incline DB Press" }] };
  assert.match(context.findExerciseNote(foundation, foundation.exercises[0]), /maintaining tension on the pecs/);
  assert.match(context.findExerciseNote(ramping, ramping.exercises[0]), /maintaining tension on the pecs/);
  assert.equal(context.findExerciseNote({ ...foundation, season: 1 }, foundation.exercises[0]), null);
  assert.equal(context.findExerciseNote({ ...foundation, week: 13 }, foundation.exercises[0]), null);
  assert.equal(context.findExerciseNote({ ...foundation, title: "Cardio day" }, foundation.exercises[0]), null);
  const renamed = { name: "Custom exercise" };
  assert.equal(context.findExerciseNote({ ...foundation, exercises: [renamed] }, renamed), null);
});

test("structural undo restores deleted weeks/exercises/sets with logs and preserves later logged edits", () => {
  const context = loadFunctions({}, ["stableSerialize", "workoutStructure", "restoreStructuralUndo"]);
  const makeWeek = (week) => ({
    id: `week-${week}`, week, title: "Upper", templateEndWeek: 12,
    planCustomized: false, shadowWorkoutId: null, status: "completed",
    exercises: [{
      id: `exercise-${week}`, planId: "bench", name: "Bench", sets: [
        { id: `a-${week}`, planId: "a", weight: "20", myoNotes: ["5"] },
        { id: `b-${week}`, planId: "b", weight: "30", reps: "10" },
      ],
    }],
  });
  const before = { workouts: [makeWeek(1), makeWeek(2)], selectedWorkoutId: "week-1", selectedWeek: 1 };
  const after = JSON.parse(JSON.stringify(before));
  after.workouts.forEach((item) => item.exercises[0].sets.shift());
  const current = JSON.parse(JSON.stringify(after));
  current.workouts[1].exercises[0].sets[0].weight = "45";
  const restored = context.restoreStructuralUndo({ before, after }, current);
  assert.equal(restored.workouts[1].exercises[0].sets[0].weight, "20");
  assert.equal(restored.workouts[1].exercises[0].sets[0].myoNotes[0], "5");
  assert.equal(restored.workouts[1].exercises[0].sets[1].weight, "45");
  const deleted = { ...before, workouts: [] };
  const recovered = context.restoreStructuralUndo({ before, after: deleted }, { ...deleted, selectedWorkoutId: null });
  assert.equal(recovered.workouts.length, 2);
  assert.equal(recovered.workouts[1].exercises[0].sets[1].reps, "10");
  const removedExercise = JSON.parse(JSON.stringify(before));
  removedExercise.workouts.forEach((item) => { item.exercises = []; });
  const recoveredExercise = context.restoreStructuralUndo({ before, after: removedExercise }, removedExercise);
  assert.equal(recoveredExercise.workouts[0].exercises[0].sets[0].weight, "20");
  current.workouts[0].exercises[0].name = "Conflicting rename";
  assert.throws(() => context.restoreStructuralUndo({ before, after }, current), /structure has changed/);
});

test("structural undo is recorded separately and non-structural saves keep the previous record", () => {
  const storage = new Map();
  const context = loadFunctions({
    pendingStructuralUndo: { label: "Delete set", before: { workouts: [{ id: "old" }] } },
    selectedProfile: "sean", storageKey: "profile.sean", PROFILE_STORAGE_PREFIX: "profile.",
    workouts: [], workout: null, selectedWorkoutId: null, selectedWeek: 1,
    selectedSeason: 1,
    cloudEnabled: false,
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    updateBailMeterFromCloud() {},
    setNoticeHidden() {}, updateUndoButton() {}, showNotice(message) { throw new Error(message); },
  }, ["readPendingCompletions", "serializeWorkoutState", "saveWorkout"]);
  context.saveWorkout();
  const undo = JSON.stringify(context.structuralUndoRecord);
  assert.equal(context.structuralUndoRecord.label, "Delete set");
  assert.equal(storage.has("profile.sean.undo"), false);
  assert.equal(context.pendingStructuralUndo, null);
  context.selectedWeek = 2;
  context.saveWorkout();
  assert.equal(JSON.stringify(context.structuralUndoRecord), undo);
});

test("set-deletion Cancel leaves data untouched and confirmed deletion records undo", () => {
  const callbacks = {};
  let recorded = 0;
  const exercise = {
    id: "exercise", name: "Bench", restTimer: { setId: "set", startedAt: 1000 },
    sets: [{ id: "set", weight: "50" }],
  };
  const context = vm.createContext({
    workout: { id: "workout", exercises: [exercise] }, workouts: [],
    document: { getElementById: (id) => ({
      addEventListener: (event, callback) => { callbacks[`${id}:${event}`] = callback; },
      close: () => callbacks["delete-set-dialog:close"](), focus() {},
    }) },
    beginStructuralUndo: () => { recorded++; }, applyWorkoutPlanEdit() {}, render() {}, saveWorkout() {},
    clearExerciseRestTimerForDeletedSet(exercise, setId) {
      if (exercise.restTimer?.setId !== setId) return false;
      exercise.restTimer = null;
      return true;
    },
  });

  test("mirroring off edits only the current week and excluded days stay deleted on reload", () => {
    const context = loadFunctions({
      mirroringEnabled: false, makeId: () => "new",
      createWorkout() { throw new Error("Deleted day must not be recreated"); },
    }, ["syncWorkoutPlan", "applyWorkoutPlanEdit", "propagateExerciseName", "prepareWorkoutTemplates"]);
    const first = { week: 1, templateId: "upper", title: "Upper", exercises: [{ planId: "a", name: "Original", sets: [] }] };
    const later = JSON.parse(JSON.stringify(first));
    later.week = 2;
    first.exercises[0].name = "Local rename";
    context.applyWorkoutPlanEdit(first, [first, later]);
    context.propagateExerciseName(first, first.exercises[0], [first, later]);
    assert.equal(later.exercises[0].name, "Original");
    first.templateEndWeek = 2;
    context.prepareWorkoutTemplates([first, later]);
    assert.equal(later.exercises[0].name, "Original");
    first.excludedWeeks = [2];
    const remaining = [first];
    context.prepareWorkoutTemplates(remaining);
    assert.equal(remaining.length, 1);
    context.mirroringEnabled = true;
    context.applyWorkoutPlanEdit(first, [first, later]);
    assert.equal(later.exercises[0].name, "Local rename");
    context.mirroringEnabled = false;
    const single = { ...first, week: 4 };
    context.applyWorkoutPlanEdit(single, [single], true);
    assert.equal(single.templateEndWeek, 4);
  });

  test("color schemes update the device theme and selected choice without changing workouts", () => {
    const schemes = ["red", "magenta", "cyan", "yellow", "orange", "lime", "ultramarine"];
    const buttons = schemes.map((scheme) => ({
      tagName: "BUTTON", dataset: { colorScheme: scheme },
      setAttribute(key, value) { this[key] = value; },
    }));
    const body = { dataset: {} };
    const context = loadFunctions({
      COLOR_SCHEMES: schemes,
      document: { body, querySelectorAll: () => buttons },
    }, ["applyColorScheme"]);
    for (const scheme of schemes) {
      context.applyColorScheme(scheme);
      assert.equal(body.dataset.colorScheme, scheme);
      buttons.forEach((button) => {
        assert.equal(button["aria-pressed"], String(button.dataset.colorScheme === scheme));
      });
    }
    assert.throws(() => context.applyColorScheme("unknown"), /Unknown/);
  });
  const start = source.indexOf('const deleteSetDialog =');
  const end = source.indexOf('\ncancelBailButton.addEventListener', start);
  vm.runInContext(source.slice(start, end), context);
  const setPending = () => vm.runInContext(
    'pendingDeleteSet = { workoutId: "workout", exerciseId: "exercise", setId: "set" };', context,
  );
  setPending();
  callbacks["cancel-delete-set:click"]();
  assert.equal(exercise.sets.length, 1);
  assert.deepEqual(exercise.restTimer, { setId: "set", startedAt: 1000 });
  assert.equal(recorded, 0);
  setPending();
  callbacks["confirm-delete-set:click"]();
  assert.equal(exercise.sets.length, 0);
  assert.equal(exercise.restTimer, null);
  assert.equal(recorded, 1);
});

test("reordering workout days applies the visible order to this week and later weeks", () => {
  const make = (week, templateId) => ({ id: `${templateId}-${week}`, week, templateId });
  const build = () => {
    const list = [];
    for (const week of [1, 2]) for (const t of ["upper", "lower", "push", "pull", "legs"]) list.push(make(week, t));
    return list;
  };
  const ids = ["upper-1", "lower-1", "pull-1", "push-1", "legs-1"];
  const run = (mirroringEnabled, orderedIds) => {
    let undoLabel = null;
    const context = loadFunctions({
      workouts: build(), mirroringEnabled, beginStructuralUndo(label) { undoLabel = label; },
    }, ["reorderWorkoutDays"]);
    const changed = context.reorderWorkoutDays(orderedIds);
    const weekOrder = (week) => context.workouts.filter((item) => item.week === week).map((item) => item.templateId);
    return { changed, undoLabel, week1: weekOrder(1), week2: weekOrder(2) };
  };
  const mirrored = run(true, ids);
  assert.equal(mirrored.changed, true);
  assert.deepEqual(mirrored.week1, ["upper", "lower", "pull", "push", "legs"]);
  assert.deepEqual(mirrored.week2, ["upper", "lower", "pull", "push", "legs"]);
  const single = run(false, ids);
  assert.deepEqual(single.week1, ["upper", "lower", "pull", "push", "legs"]);
  assert.deepEqual(single.week2, ["upper", "lower", "push", "pull", "legs"]);
  const unchanged = run(true, ["upper-1", "lower-1", "push-1", "pull-1", "legs-1"]);
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.undoLabel, null);
});
