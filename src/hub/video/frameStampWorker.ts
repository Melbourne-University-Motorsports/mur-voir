// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// The RTCRtpScriptTransform worker for the car camera. It reads each received frame's capture-time SEI, posts
// { rtp, stamp } to the page and passes the frame on unchanged.

import { stampTransform } from "./frameStamps";

interface TransformEvent {
  transformer: { readable: ReadableStream; writable: WritableStream };
}

const scope = self as unknown as {
  onrtctransform: ((event: TransformEvent) => void) | null;
  postMessage(message: unknown): void;
};

scope.onrtctransform = (event) => {
  const { readable, writable } = event.transformer;
  readable
    .pipeThrough(stampTransform((message) => scope.postMessage(message)))
    .pipeTo(writable)
    .catch(() => {
      // The receiver closed. Nothing to clean up.
    });
};
