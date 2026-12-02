// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import assert from "node:assert/strict";
import test from "node:test";
import { DESKTOP_RENDER_CONTEXT, makeRenderContext, renderContextForTab } from "../src/shared/renderers/RenderContext";
import TabType from "../src/shared/TabType";

test("a render context keeps its identity until a field changes", () => {
  const phone = makeRenderContext(null, {
    layout: "phone",
    colorScheme: "standard",
    satellite: false,
    touchGestures: true
  });
  assert.equal(makeRenderContext(phone, { ...phone }), phone);
  const outdoor = makeRenderContext(phone, { ...phone, colorScheme: "outdoor" });
  assert.notEqual(outdoor, phone);
  assert.equal(outdoor.colorScheme, "outdoor");
  assert.ok(Object.isFrozen(outdoor));
});

test("renderers called without a context draw as the desktop hub", () => {
  assert.deepEqual(DESKTOP_RENDER_CONTEXT, {
    layout: "desktop",
    colorScheme: "standard",
    satellite: false,
    touchGestures: false
  });
});

test("the Trackside tab draws in the trackside layout on a wide screen only", () => {
  const trackside = renderContextForTab(DESKTOP_RENDER_CONTEXT, TabType.Trackside);
  assert.equal(trackside.layout, "trackside");
  assert.equal(renderContextForTab(DESKTOP_RENDER_CONTEXT, TabType.Trackside), trackside, "same object each frame");
  assert.equal(renderContextForTab(DESKTOP_RENDER_CONTEXT, TabType.LineGraph), DESKTOP_RENDER_CONTEXT);
  const phone = makeRenderContext(null, { ...DESKTOP_RENDER_CONTEXT, layout: "phone", touchGestures: true });
  assert.equal(renderContextForTab(phone, TabType.Trackside), phone);
});
