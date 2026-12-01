// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { bindPopupButtons, connectPopup } from "./shared/popup";

const ASSET_INPUT = document.getElementById("asset") as HTMLInputElement;
const PROGRESS_TEXT = document.getElementById("progress") as HTMLTableCellElement;

connectPopup(
  () => {},
  (messagePort) => {
    // Close function
    function confirm() {
      if (ASSET_INPUT.files !== null && ASSET_INPUT.files.length > 0) {
        PROGRESS_TEXT.innerText = "Uploading file...";
        const API_ENDPOINT = "../uploadAsset";
        const request = new XMLHttpRequest();
        const formData = new FormData();

        request.open("POST", API_ENDPOINT, true);
        request.onloadend = () => {
          if (request.status === 200) {
            messagePort.postMessage(null); // close window
          } else {
            PROGRESS_TEXT.innerText =
              request.statusText.length > 0 ? `Upload failed: ${request.statusText}` : "Upload failed";
          }
        };
        // HTML prevents selecting multiple files
        formData.append("file", ASSET_INPUT.files[0]);
        request.send(formData);
      } else {
        messagePort.postMessage(null);
      }
    }

    bindPopupButtons(confirm, () => messagePort.postMessage(null));
  }
);
