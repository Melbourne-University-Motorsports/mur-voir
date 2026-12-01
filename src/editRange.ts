// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { bindPopupButtons, connectPopup } from "./shared/popup";
import { parseCriticalLimit } from "./shared/Trackside";
import { cleanFloat } from "./shared/util";

const MIN_INPUT = document.getElementById("min") as HTMLInputElement;
const MAX_INPUT = document.getElementById("max") as HTMLInputElement;

connectPopup<any>((data, messagePort) => {
  const limits = data.limits === true;
  let range: [number | null, number | null] = limits ? data.range : data;
  if (limits) {
    document.title = data.side === "low" ? "Set critical minimum" : "Set critical maximum";
    const field = document.getElementById("field")!;
    field.innerText = data.field.split("/").pop() || data.field;
    field.title = data.field;
    document.getElementById("max-label")!.innerText = "Critical maximum";
    document.getElementById("min-label")!.innerText = "Critical minimum";
    MAX_INPUT.title = "Critical maximum";
    MIN_INPUT.title = "Critical minimum";
    MAX_INPUT.placeholder = MIN_INPUT.placeholder = "No limit";
    document.querySelectorAll<HTMLElement>(".limits").forEach((row) => (row.hidden = false));
    MIN_INPUT.closest("tr")!.hidden = data.side !== "low";
    MAX_INPUT.closest("tr")!.hidden = data.side !== "high";
    document.querySelectorAll<HTMLElement>(".unit").forEach((cell) => {
      cell.innerText = data.unit;
      cell.hidden = data.unit === "";
    });
  }

  // Update values
  MIN_INPUT.value = range[0] === null ? "" : (limits ? range[0] : cleanFloat(range[0])).toString();
  MAX_INPUT.value = range[1] === null ? "" : (limits ? range[1] : cleanFloat(range[1])).toString();
  (limits && data.side === "low" ? MIN_INPUT : MAX_INPUT).select();

  // Close function
  function confirm() {
    if (limits) {
      // A number input reports partial text such as "-" as blank, so treat it as invalid instead.
      const text = (input: HTMLInputElement) => (input.validity.badInput ? "invalid" : input.value);
      const result = parseCriticalLimit(data.side, text(data.side === "low" ? MIN_INPUT : MAX_INPUT), range);
      if ("error" in result) document.getElementById("error")!.innerText = result.error;
      else messagePort.postMessage(result.range);
      return;
    }
    let min = Number(MIN_INPUT.value);
    let max = Number(MAX_INPUT.value);
    if (min !== null && max !== null && min >= max) {
      alert("Maximum must be greater than minimum.");
    } else {
      messagePort.postMessage([min, max]);
    }
  }

  bindPopupButtons(confirm, () => messagePort.postMessage(range));
});
