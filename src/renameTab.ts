// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { bindPopupButtons, connectPopup } from "./shared/popup";

const NAME_INPUT = document.getElementById("name") as HTMLInputElement;

connectPopup<string>((oldName, messagePort) => {
  // Update values
  NAME_INPUT.value = oldName;
  NAME_INPUT.select();

  bindPopupButtons(
    () => messagePort.postMessage(NAME_INPUT.value),
    () => messagePort.postMessage(oldName)
  );
});
