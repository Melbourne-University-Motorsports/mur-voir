// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { CaptureStamp, findCaptureStamp } from "../../shared/video/captureStamp";

/** One received video frame: its RTP timestamp and its capture stamp, if it carried one. */
export interface FrameStampMessage {
  rtp: number;
  stamp: CaptureStamp | null;
}

interface EncodedFrame {
  data: ArrayBuffer;
  getMetadata(): { rtpTimestamp?: number };
}

/**
 * An encoded-frame transform that reports each frame's capture stamp and passes the frame on unchanged. Used in
 * the RTCRtpScriptTransform worker and with Chromium's createEncodedStreams on the page.
 */
export function stampTransform(report: (message: FrameStampMessage) => void): TransformStream {
  return new TransformStream<EncodedFrame, EncodedFrame>({
    transform(frame, controller) {
      try {
        const rtp = frame.getMetadata().rtpTimestamp;
        if (rtp !== undefined) report({ rtp, stamp: findCaptureStamp(new Uint8Array(frame.data)) });
      } catch (error) {
        console.warn("Video frame stamp unreadable", error);
      }
      controller.enqueue(frame);
    }
  });
}
