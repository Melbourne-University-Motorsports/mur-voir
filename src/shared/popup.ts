// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// Wiring shared by the popup pages, which talk to the main process over a port it sends them.

/**
 * Waits for the opener's port, dims the buttons while the popup is unfocused and passes every other
 * message to `onMessage`.
 */
export function connectPopup<T>(onMessage: (data: T, port: MessagePort) => void, onPort?: (port: MessagePort) => void) {
  window.addEventListener("message", (event) => {
    if (event.data !== "port") return;
    const port = event.ports[0];
    port.onmessage = ({ data }) => {
      if (typeof data === "object" && data !== null && "isFocused" in data) {
        Array.from(document.getElementsByTagName("button")).forEach((button) =>
          button.classList.toggle("blurred", !data.isFocused)
        );
        return;
      }
      onMessage(data, port);
    };
    onPort?.(port);
  });
}

/** Wires the popup's #exit and #confirm buttons. Enter also confirms. */
export function bindPopupButtons(confirm: () => void, exit: () => void) {
  document.getElementById("exit")!.addEventListener("click", () => exit());
  document.getElementById("confirm")!.addEventListener("click", () => confirm());
  window.addEventListener("keydown", (event) => {
    if (event.code === "Enter") confirm();
  });
}
