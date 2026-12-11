# Simple Pressure / Flow Profile Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Insight-style PRESSURE / FLOW editor with sliders that reads a profile's steps back into knob values and writes them again with the classic rules.

**Architecture:** A pure module (`js/simple-profile.js`) turns steps into a small "simple" object and back; a profile counts as simple only if that round trip gives the same steps. A DOM module (`js/simple-editor.js`) draws the screen with custom pointer sliders and saves through the existing `store.saveProfile`. `main.js` picks the simple or the advanced editor when "프로파일 편집" is pressed.

**Tech Stack:** vanilla ES modules, `node --test`, Playwright e2e against `tools/mock-decaid.js`.

**Spec:** `docs/superpowers/specs/2026-12-11-simple-profile-editor-design.md`

## Global Constraints

- No code copied from de1app; rules are rewritten from reading `profile.tcl` `pressure_to_advanced_list` / `flow_to_advanced_list`.
- Slider ranges: seconds 0–60 step 1; pressure 0–12 step 0.1; flow 0–8 step 0.1; weight 0–100 step 0.1 (keypad allows up to 2000). Temperature +/− 0.5 °C, 0–105.
- Vertical slider = the profile's goal unit (pressure profile: preinfuse exit pressure, hold pressure, decline end pressure; flow profile: preinfuse flow, hold flow, decline end flow). Horizontal = times, limits, and the other preinfuse value.
- Limit 0 shows "끔". Default limit range when none: flow limit 1.0, pressure limit 0.9.
- Switch defaults: pressure → hold 9 bar, decline end 6 bar; flow → hold 2.0, decline end 1.0; limit off.
- Saved profile carries `legacy_profile_type` `settings_2a` (pressure) / `settings_2b` (flow).
- Built-in profiles are never overwritten; title gets " (수정)" like the advanced editor.

## Review Focus

1. Step values arrive as strings from Decaid (`"4.0"`); reading must coerce numbers.
2. A profile whose temperatures differ between steps must open in the advanced editor.
3. Flow profile with hold 0 has no decline step; reading `[]` remainder must keep the kind from `legacy_profile_type`.
4. Pressure hold exactly 3 s vs forced rise in front of decline produce the same steps; either reading must round-trip.
5. Slider drag outside the track clamps to its ends; a keypad value above the slider max is kept and shown.

---

### Task 1: Reading and writing simple profiles

**Files:** Create `js/simple-profile.js`, `test/simple-profile.test.js`.

**Interfaces — Produces:**
- `readSimple(profile) -> Simple | null`
- `Simple = { kind: 'pressure'|'flow', temperature, boost: boolean, pre: { seconds, flow, pressure }, hold: { seconds, goal, limit, range }, decline: { seconds, goal }, weight }`
- `buildSteps(simple) -> { steps, countStart }`
- `applySimple(profile, simple) -> profile` (deep copy with new steps, `target_volume_count_start`, `target_weight`, `legacy_profile_type`)
- `switchKind(simple, kind) -> void`
- `SPEC[key] -> { min, max, step, digits, unit, off?, vertical? }`, keys `temperature, pre.seconds, pre.flow, pre.pressure, hold.seconds, hold.goal, hold.limit, decline.seconds, decline.goal, weight`; `spec(simple, key)` returns the unit for the kind.
- `get(simple, key)`, `set(simple, key, v)` (clamped to keypad max, rounded to step), `text(simple, key)`, `fraction(simple, key)` (0–1 on the slider), `fromFraction(simple, key, f)`.

- [ ] Step 1: tests — fixtures copied as data from Decaid's 7 basic profiles (step lists from `assets/defaultProfiles`: Trendy 6 bar, Traditional lever, Two spring lever, manual pressure, two Flow profiles, manual flow): each `readSimple` is non-null and `buildSteps` gives the same pumps/transitions/goals/seconds/exits/limiter values. Plus: Traditional lever reads `{kind:'pressure', pre:{seconds:20, flow:8, pressure:4}, hold:{seconds:8, goal:9, limit:0}, decline:{seconds:27, goal:0}, weight:36, boost:true}`; mock "Turbo Shot" reads null; differing temperatures read null; string values read as numbers; `set(s,'hold.goal',99)` gives 12; `set(s,'weight',150)` keeps 150, `fraction` 1; `switchKind(s,'flow')` gives hold 2.0 decline 1.0 limit 0; `applySimple` writes `legacy_profile_type` and countStart (lever: 3).
- [ ] Step 2: `node --test test/simple-profile.test.js` → FAIL (module missing).
- [ ] Step 3: implement. `readSimple` parses leniently (leading flow steps with a pressure-over exit = preinfuse; rest by pump; fast steps = rise/hold, smooth = decline) then accepts only if `buildSteps` matches.
- [ ] Step 4: `node --test` → all pass.
- [ ] Step 5: commit.

### Task 2: The simple editor screen

**Files:** Create `js/simple-editor.js`; modify `index.html` (new `#simple` block next to `#editor`), `css/skin.css` (layout + slider), `js/main.js` (choose editor), `js/profile-editor.js` (`open({ profile, title })` accepts a draft), `tools/e2e.js`.

**Interfaces — Consumes:** Task 1 functions, `drawPreview`, `E.preview`, `store.saveProfile`, `pad.open`.
**Produces:** `createSimpleEditor(root, store, pad, { onAdvanced(profile, title) }) -> { open(), close() }`. DOM: `#simple`, `#sp-title`, `[data-kind]` buttons, `.sp-panel` ×4, sliders `.sl[data-key]` with `.sl-thumb`, values `.sl-value[data-key]`, `#sp-temp-up/down`, `#sp-advanced`, `#sp-cancel`, `#sp-ok`, `#sp-error`, `#sp-preview`.

- [ ] Step 1: e2e scenarios (fail first):
  - "a lever profile opens the simple editor with Insight's panels": workflow profile set to Traditional lever shape; edit → `#simple` visible, `#editor` hidden; panel titles `1: 예열`, `2: 올리고 유지`, `3: 내리기`, `4: 무게에서 정지`; values `20초`, `8.0 mL/s`, `4.0 bar`, `8초`, `9.0 bar`, `끔`, `27초`, `0.0 bar`, `36.0 g`, temp `92.0°C`; hold pressure slider is vertical (taller than wide), hold time horizontal; graph above panels; no overflow; screenshot `simple-editor.png`.
  - "the simple editor's sliders, keypad and kind switch save new steps": drag hold-pressure thumb to top → `12.0 bar`; tap value, keypad `8.5`; temp up → `92.5°C`; save as "내 레버" → saved steps hold pressure 8.5, temps 92.5, `legacy_profile_type` settings_2a. Then reopen, switch to 유량 → panel 2 `2: 유지`, `2.0 mL/s`, limit `끔`; "고급 편집으로" → `#editor` visible with the same step count.
  - Existing "keeps the classic layout" still opens `#editor` for Turbo Shot.
- [ ] Step 2: `node tools/e2e.js` → the two new FAIL.
- [ ] Step 3: implement screen, sliders (pointer capture, vertical/horizontal, redraw on move), routing.
- [ ] Step 4: `node --test` and `node tools/e2e.js` → all pass.
- [ ] Step 5: README line, commit, push.
